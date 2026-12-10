import { useState, useEffect } from 'react';
import './Account.css';
const base = import.meta.env.VITE_SERVER_URL || 'http://localhost:3001';
type User = { id: string; name: string; email: string };
type Board = { room_id: string; label: string };
export default function Account({ openBoard }: { openBoard: (id: string) => void }) {
    const [token, setToken] = useState(() => sessionStorage.getItem('cb_session') || '');
    const [user, setUser] = useState<User | null>(null);
    const [boards, setBoards] = useState<Board[]>([]);
    const [mode, setMode] = useState<'login' | 'signup' | 'dashboard' | null>(null);
    const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [name, setName] = useState('');
    const [room, setRoom] = useState(''), [label, setLabel] = useState('');
    const [error, setError] = useState(''), [busy, setBusy] = useState(false);
    async function api(path: string, body?: object, auth = token) {
        const res = await fetch(`${base}/api/auth/${path}`, { method: body ? 'POST' : 'GET', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const data = await res.json(); if (!res.ok) throw new Error(data.message || 'Request failed'); return data;
    }
    useEffect(() => { if (!token) return; let live = true; fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } }).then(async r => { if (r.status === 401) { if (live) { sessionStorage.removeItem('cb_session'); setToken(''); setUser(null); } return; } if (!r.ok) throw Error('Account service unavailable'); const d = await r.json(); if (live) setUser(d.user); }).catch(() => { if (live) setError('Account service unavailable. Guest access still works.'); }); return () => { live = false; }; }, [token]);
    async function run(fn: () => Promise<void>) { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : 'Request failed'); } finally { setBusy(false); } }
    async function dashboard() { setMode('dashboard'); await run(async () => setBoards((await api('boards')).boards)); }
    function close() { if (!busy) { setMode(null); setPassword(''); setError(''); } }
    return <div className="cb-account">
        <button type="button" className="btn" onClick={() => { if (user) void dashboard(); else { setError(''); setMode('login'); } }}>{user ? 'My boards' : 'Log in / Sign up'}</button>
        {mode && <div className="cb-account-overlay" onClick={close} onKeyDown={e => { if (e.key === 'Escape') close(); }}><section role="dialog" aria-modal="true" aria-label="CollabBoard account" className="cb-account-dialog" onClick={e => e.stopPropagation()}>
            <button type="button" className="cb-account-close" onClick={close} disabled={busy} aria-label="Close">×</button>
            <h2>{mode === 'dashboard' ? `Hello, ${user?.name || ''}` : mode === 'signup' ? 'Create account' : 'Welcome back'}</h2>
            {error && <p role="alert">{error}</p>}
            {mode !== 'dashboard' ? <form onSubmit={e => { e.preventDefault(); void run(async () => { const d = await api(mode, { email, password, name }, ''); sessionStorage.setItem('cb_session', d.token); setToken(d.token); setUser(d.user); setPassword(''); setBoards((await api('boards', undefined, d.token)).boards); setMode('dashboard'); }); }}>
                {mode === 'signup' && <label>Name<input required maxLength={80} value={name} onChange={e => setName(e.target.value)} autoComplete="name" /></label>}
                <label>Email<input autoFocus type="email" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" /></label>
                <label>Password<input type="password" required minLength={12} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} /></label>
                <button disabled={busy}>{mode === 'signup' ? 'Sign up' : 'Log in'}</button><button type="button" disabled={busy} onClick={() => { setMode(mode === 'signup' ? 'login' : 'signup'); setError(''); }}> {mode === 'signup' ? 'Already have an account?' : 'Create an account'}</button><button type="button" onClick={close}>Continue as guest</button>
            </form> : <><p>Your saved board links. Anyone with a room link can still edit its board.</p><button disabled={busy} onClick={() => void run(async () => { const id = crypto.randomUUID(); await api('boards', { room_id: id, label: 'Untitled board' }); openBoard(id); })}>＋ New board</button>
                <form onSubmit={e => { e.preventDefault(); void run(async () => { let id = room.trim(); if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) id = new URL(id).searchParams.get('room') || ''; await api('boards', { room_id: id, label: label.trim() || 'Shared board' }); setBoards((await api('boards')).boards); setRoom(''); setLabel(''); }); }}><label>Save invitation link or room ID<input required value={room} onChange={e => setRoom(e.target.value)} /></label><label>Board shortcut name<input maxLength={100} value={label} onChange={e => setLabel(e.target.value)} /></label><button disabled={busy}>Save board link</button></form>
                <div className="cb-account-boards">{boards.map(b => <div key={b.room_id}><button disabled={busy} onClick={() => openBoard(b.room_id)}>{b.label}</button><button disabled={busy} onClick={() => void run(async () => { await api('boards/remove', { room_id: b.room_id }); setBoards((await api('boards')).boards); })}>Remove link</button></div>)}</div>
                <button disabled={busy} onClick={() => void run(async () => { await api('logout', {}); sessionStorage.removeItem('cb_session'); setToken(''); setUser(null); setBoards([]); setMode(null); })}>Log out</button></>}
        </section></div>}
    </div>;
}
