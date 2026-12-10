# CollabBoard — Real-Time Collaborative Whiteboard

CollabBoard is a full-stack, Figma-inspired collaborative whiteboard that enables multiple users to create, visualize and organize ideas together in real time.

Built using CRDT-based synchronization, distributed communication and persistent storage, CollabBoard supports concurrent editing, offline collaboration and seamless reconnection.

## Live Demo



https://github.com/user-attachments/assets/ff5e6569-28ba-4f9c-a00f-d5880eede1e6


- [Launch CollabBoard](https://collabboard-frontend-zs86.onrender.com)
- [Backend Health Status](https://collabboard-k2jl.onrender.com/api/health)

The application uses free-tier cloud hosting, so the initial backend connection may experience a cold-start delay.

## Features

### Collaborative Workspace
- Real-time multi-user editing
- Live collaborator cursors and presence
- Shareable board invitation links
- Guest collaboration
- CRDT-based conflict resolution
- Offline editing and automatic reconnection

### Design Tools
- Figma-inspired workspace
- Freehand drawing and eraser
- Rectangles, ellipses, lines and arrows
- Text and sticky notes
- Object selection, movement and resizing
- Multiple pages and layers
- Layer visibility, locking and ordering
- Customizable object properties
- Pan and zoom
- Undo and redo

### Account Management
- User registration and authentication
- Secure password hashing using scrypt
- Expiring authentication sessions
- Personal dashboard
- Account-specific saved board links
- Optional guest access

### Data Management
- PostgreSQL-backed board persistence
- Incremental CRDT update storage
- Automatic and manual snapshots
- Version history and restoration
- IndexedDB-based offline storage
- PNG and PDF exports

### Distributed Architecture
- Redis-backed Socket.IO adapter
- Multi-instance backend support
- Batched database writes
- Merged CRDT broadcasts
- PostgreSQL advisory locks
- Docker containerization
- Cloud deployment

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React, TypeScript, Vite, CSS |
| Backend | Node.js, Express.js |
| Real-time communication | Socket.IO |
| Conflict resolution | Yjs CRDT |
| Database | PostgreSQL, Neon |
| Distributed messaging | Redis, Valkey |
| Offline storage | IndexedDB |
| Authentication | Node.js Crypto, scrypt |
| Export | Canvas API, jsPDF |
| Infrastructure | Docker, Docker Compose, Nginx |
| Deployment | Render, Neon |
| Version control | Git, GitHub |

## System Architecture

```mermaid
flowchart TD
    A[React Client A] <--> B[Node.js Server A]
    C[React Client B] <--> D[Node.js Server B]
    A <--> E[IndexedDB]
    C <--> F[IndexedDB]
    B <--> G[Redis Pub/Sub]
    D <--> G
    B <--> H[(PostgreSQL)]
    D <--> H
```

Yjs handles conflict-free document synchronization. Socket.IO transports updates between clients and backend instances, while Redis distributes events across servers. PostgreSQL stores durable board updates, snapshots and account data.

## Performance Testing

A local distributed load test was conducted using four independent client processes and two backend instances.

| Metric | Result |
|---|---:|
| Concurrent users | 100 |
| Backend instances | 2 |
| Client processes | 4 |
| Successful updates | 500 |
| Expected update deliveries | 49,500 |
| Actual update deliveries | 49,500 |
| Synchronization success | 100% |
| Failed updates | 0 |
| Unexpected disconnections | 0 |
| Average latency | 111.22 ms |
| P50 latency | 109.31 ms |
| P95 latency | 171.47 ms |
| P99 latency | 190.00 ms |
| Cross-server P95 latency | 178.11 ms |

Persistence batching, document caching and merged broadcasts were implemented to reduce synchronization overhead.

The initial sub-100 ms P95 target was not achieved. These measurements represent local benchmark results rather than production cloud performance.

## Local Development

### Prerequisites

- Node.js and npm
- PostgreSQL
- Redis
- Git

### Clone the repository

```bash
git clone https://github.com/virakshi07/collabboard.git
cd collabboard
```

### Install dependencies

```bash
npm install
cd client
npm install
cd ..
```

### Configure environment variables

Create a `.env` file in the project root.

```env
PORT=3001
DB_HOST=localhost
DB_PORT=5433
DB_USER=postgres
DB_PASSWORD=your_password
DB_NAME=collabboard
REDIS_URL=redis://127.0.0.1:6379
CLIENT_ORIGIN=http://localhost:5173
```

Alternatively, configure `DATABASE_URL` for a hosted PostgreSQL database.

Initialize the database using:

- `database/init.sql`
- `database/auth.sql`

Never commit environment files or database credentials.

### Start the backend

```bash
npm run server
```

### Start the frontend

In a separate terminal:

```bash
cd client
npm run dev
```

Open `http://localhost:5173`.

### Production Build

```bash
cd client
npm run build
```

## Security

- Password hashing with scrypt
- Expiring authentication sessions
- HTTP and Socket.IO rate limiting
- Origin validation and restricted CORS
- Helmet security headers
- Request and update validation
- Parameterized PostgreSQL queries
- Environment-based credential management

## Current Limitations

- Boards remain accessible to users with their invitation links.
- Private boards and role-based permissions are not implemented.
- Email verification and password recovery are not implemented.
- Free-tier hosting may introduce cold-start delays.
- Performance benchmarks were conducted locally.

## Future Enhancements

- Role-based board permissions
- Private workspaces
- Email verification and password recovery
- Further synchronization latency optimization
- Expanded automated testing and monitoring

## Author

**Virakshi Dhawar**

[GitHub Profile](https://github.com/virakshi07)
