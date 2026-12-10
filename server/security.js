import helmet from "helmet";
import cors from "cors";
import { rateLimit } from "express-rate-limit";

const allowedOrigins = new Set(
  (
    process.env.CLIENT_ORIGIN ||
    "http://localhost:5173,http://localhost:5174"
  )
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

export function isAllowedOrigin(origin) {
  return !origin || allowedOrigins.has(origin);
}

export const corsOptions = {
  origin(origin, callback) {
    callback(null, isAllowedOrigin(origin));
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
};

export function validateEnvironment() {
  const required = ["REDIS_URL"];

  if (!process.env.DATABASE_URL) {
    required.push(
      "DB_HOST",
      "DB_PORT",
      "DB_USER",
      "DB_PASSWORD",
      "DB_NAME"
    );
  }

  for (const key of required) {
    if (!process.env[key]?.trim()) {
      throw new Error(
        `Missing required environment variable: ${key}`
      );
    }
  }

  const portKeys = process.env.DATABASE_URL
    ? ["PORT"]
    : ["DB_PORT", "PORT"];

  for (const key of portKeys) {
    const port = Number(
      process.env[key] || (key === "PORT" ? 3001 : "")
    );

    if (
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      throw new Error(`Invalid port: ${key}`);
    }
  }

  if (process.env.DATABASE_URL) {
    const databaseUrl = new URL(process.env.DATABASE_URL);

    if (
      !["postgres:", "postgresql:"].includes(
        databaseUrl.protocol
      )
    ) {
      throw new Error("Invalid PostgreSQL URL");
    }
  }

  const redisUrl = new URL(process.env.REDIS_URL);

  if (!["redis:", "rediss:"].includes(redisUrl.protocol)) {
    throw new Error("Invalid Redis URL");
  }
}

export function configureHttpSecurity(app) {
  app.disable("x-powered-by");

  app.use(helmet());

  app.use((req, res, next) => {
    if (!isAllowedOrigin(req.headers.origin)) {
      return res.status(403).json({
        message: "Origin not allowed",
      });
    }

    next();
  });

  app.use(cors(corsOptions));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req) => req.path === "/health",
    message: {
      message: "Too many requests. Please try again later.",
    },
  });

  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req) => req.method !== "POST",
    message: {
      message: "Too many write requests.",
    },
  });

  app.use("/api", apiLimiter);
  app.use("/api", writeLimiter);
}

const eventLimits = {
  "board:join": 10,
  "yjs:update": 100,
  "cursor:move": 60,
  "cursor:leave": 30,
  "board:restore-local": 5,
  "board:stroke:add": 100,
  "board:undo": 30,
  "board:clear": 10,
};

export function configureSocketSecurity(socket) {
  const buckets = new Map();

  socket.use((packet, next) => {
    const event = packet[0];

    const acknowledge = packet[packet.length - 1];

    function reject(message) {
      if (typeof acknowledge === "function") {
        acknowledge({
          success: false,
          message,
        });
      }

      next(new Error(message));
    }

    if (!Object.hasOwn(eventLimits, event)) {
      return reject("Unsupported event");
    }

    const now = Date.now();

    let bucket = buckets.get(event);

    if (!bucket || now - bucket.startedAt >= 1000) {
      bucket = {
        startedAt: now,
        count: 0,
      };

      buckets.set(event, bucket);
    }

    bucket.count++;

    if (bucket.count > eventLimits[event]) {
      return reject("Event rate limit exceeded");
    }

    next();
  });

  socket.on("error", () => {
    // Rejected packets must not crash the server.
  });

  socket.on("disconnect", () => {
    buckets.clear();
  });
}