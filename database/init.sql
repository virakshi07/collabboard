CREATE TABLE IF NOT EXISTS boards (
    board_id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT 'Untitled Board',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS board_snapshots (
    id BIGSERIAL PRIMARY KEY,
    board_id TEXT NOT NULL,
    snapshot BYTEA NOT NULL,
    last_update_id BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    FOREIGN KEY (board_id)
        REFERENCES boards(board_id)
        ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS board_updates (
    id BIGSERIAL PRIMARY KEY,
    board_id TEXT NOT NULL,
    update_data BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    FOREIGN KEY (board_id)
        REFERENCES boards(board_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_board_snapshots
ON board_snapshots(board_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_board_updates
ON board_updates(board_id, id);

CREATE INDEX IF NOT EXISTS idx_board_snapshots_latest
ON board_snapshots(board_id, last_update_id DESC, id DESC);