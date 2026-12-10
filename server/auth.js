import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import pool from './db.js';
const derive = promisify(scrypt);
const router = express.Router();
const digest = token => createHash('sha256').update(token).digest('hex');
const limiter = rateLimit({windowMs: 15*60*1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false, message: {message:'Too many attempts. Try again later.'}});
let active = 0;
async function hash(password, salt) { return (await derive(password, salt, 64, {N:32768,r:8,p:1,maxmem:64*1024*1024})).toString('hex'); }
async function session(user, res) {
 const token = randomBytes(32).toString('hex');
 await pool.query('INSERT INTO cb_sessions VALUES ($1,$2,now()+interval \'7 days\')',[digest(token),user.id]);
 res.json({token,user:{id:user.id,name:user.name,email:user.email}});
}
router.use((req,res,next)=>{res.set('Cache-Control','no-store');next();});
for (const mode of ['signup','login']) router.post('/'+mode, limiter, async (req,res)=>{
 const {email: raw,password,name: rawName}=req.body || {};
 const email=typeof raw==='string'?raw.trim().toLowerCase():'';
 const name=typeof rawName==='string'?rawName.trim():'';
 if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||typeof password!=='string'||password.length<12||password.length>128||(mode==='signup'&&(!name||name.length>80))) return res.status(400).json({message:'Enter a valid email, name (for signup), and password of 12–128 characters.'});
 if(active>=4)return res.status(429).json({message:'Server busy. Try again shortly.'});
 active++;
 try {
 if(mode==='signup'){
 const salt=randomBytes(16).toString('hex'); const key=await hash(password,salt);
 const result=await pool.query('INSERT INTO cb_users VALUES ($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id,email,name',[randomUUID(),email,name,salt+':'+key]);
 if(!result.rowCount)return res.status(409).json({message:'Unable to create account. Try signing in.'});
 await session(result.rows[0],res);
 }else{
 const {rows:[user]}=await pool.query('SELECT * FROM cb_users WHERE email=$1',[email]);
 const [salt,key]=(user?.password_hash||'00000000000000000000000000000000:'+ '0'.repeat(128)).split(':');
 const actual=await hash(password,salt);
 if(!timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(key,'hex'))||!user)return res.status(401).json({message:'Invalid email or password.'});
 await session(user,res);
 }
 }finally{active--;}
});
router.use(async(req,res,next)=>{
 const token=/^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization||'')?.[1];
 if(!token)return res.status(401).json({message:'Please sign in.'});
 const {rows:[user]}=await pool.query('SELECT u.id,u.name,u.email FROM cb_sessions s JOIN cb_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()',[digest(token)]);
 if(!user)return res.status(401).json({message:'Session expired. Please sign in.'});
 req.account=user; req.tokenHash=digest(token); next();
});
router.get('/me',(req,res)=>res.json({user:req.account}));
router.post('/logout',async(req,res)=>{await pool.query('DELETE FROM cb_sessions WHERE token_hash=$1',[req.tokenHash]);res.json({ok:true});});
router.get('/boards',async(req,res)=>{const {rows}=await pool.query('SELECT room_id,label FROM cb_saved_boards WHERE user_id=$1 ORDER BY saved_at DESC LIMIT 500',[req.account.id]);res.json({boards:rows});});
router.post('/boards',async(req,res)=>{
 const {room_id,label}=req.body||{};
 if(typeof room_id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(room_id)||typeof label!=='string'||!label.trim()||label.length>100)return res.status(400).json({message:'Invalid board shortcut.'});
 await pool.query('INSERT INTO cb_saved_boards(user_id,room_id,label) VALUES($1,$2,$3) ON CONFLICT(user_id,room_id) DO UPDATE SET label=excluded.label,saved_at=now()',[req.account.id,room_id,label.trim()]);res.json({ok:true});
});
router.post('/boards/remove',async(req,res)=>{await pool.query('DELETE FROM cb_saved_boards WHERE user_id=$1 AND room_id=$2',[req.account.id,typeof req.body?.room_id==='string'?req.body.room_id:'']);res.json({ok:true});});
router.use((err,req,res,next)=>{console.error('Account request failed:',err.code||err.name);if(res.headersSent)return next(err);res.status(500).json({message:'Account service unavailable. Guest boards still work.'});});
export default router;
