
const { io } = require("socket.io-client");
const Y = require("yjs");
const { performance } = require("node:perf_hooks");

const TOTAL_USERS = Number(process.argv[2] || 10);
const UPDATES_PER_USER = 5;
const TIMEOUT = 30000;

const SERVERS = [
  "http://localhost:3001",
  "http://localhost:3002",
];

const BOARD_ID = `loadtest-${Date.now()}`;

const clients = [];
const sentUpdates = new Map();
const latencies = [];
const crossServerLatencies = [];
const received = new Set();

let failedConnections = 0;
let successfulUpdates = 0;
let failedUpdates = 0;
let disconnects = 0;

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function percentile(values, p) {
  if (!values.length) return 0;

  const sorted = [...values].sort((a, b) => a - b);

  return sorted[
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  ];
}

function average(values) {
  if (!values.length) return 0;

  return (
    values.reduce((sum, value) => sum + value, 0) /
    values.length
  );
}

function createClient(index) {
  return new Promise((resolve) => {
    const server = SERVERS[index % SERVERS.length];

    const doc = new Y.Doc();
    const testData = doc.getMap("load-test");

    const socket = io(server, {
      transports: ["websocket"],
      reconnection: false,
      forceNew: true,
      autoConnect: false,
      timeout: TIMEOUT,
    });

    const client = {
      index,
      server,
      socket,
      doc,
      testData,
      ready: false,
    };

    clients.push(client);

    let settled = false;

    function finish(success) {
      if (settled) return;

      settled = true;
      clearTimeout(timer);

      client.ready = success;

      if (!success) {
        failedConnections++;
        socket.disconnect();
      }

      resolve(success);
    }

    const timer = setTimeout(() => {
      finish(false);
    }, TIMEOUT);

    testData.observe((event) => {
      for (const key of event.keysChanged) {
        const sent = sentUpdates.get(key);

        if (!sent || sent.sender === index) continue;

        const receiptId = `${index}:${key}`;

        if (received.has(receiptId)) continue;

        received.add(receiptId);

        const latency = performance.now() - sent.time;

        latencies.push(latency);

        if (sent.server !== server) {
          crossServerLatencies.push(latency);
        }
      }
    });

    socket.on("connect", () => {
      socket.emit("board:join", BOARD_ID);
    });

    socket.on("yjs:sync", (update) => {
      Y.applyUpdate(doc, new Uint8Array(update));
      finish(true);
    });

    socket.on("yjs:update", (update) => {
      Y.applyUpdate(doc, new Uint8Array(update));
    });

    socket.on("connect_error", () => {
      finish(false);
    });

    socket.on("board:error", (error) => {
      console.error("Board error:", error);
      if (!settled) finish(false);
    });

    socket.on("disconnect", () => {
      if (client.ready) disconnects++;
    });

    socket.connect();
  });
}

async function sendUpdate(client, sequence) {
  if (!client.socket.connected) {
    failedUpdates++;
    return;
  }

  const key = `${client.index}-${sequence}`;

  const stateVector = Y.encodeStateVector(client.doc);

  client.testData.set(key, {
    user: client.index,
    sequence,
    timestamp: Date.now(),
  });

  const update = Y.encodeStateAsUpdate(
    client.doc,
    stateVector
  );

  sentUpdates.set(key, {
    time: performance.now(),
    sender: client.index,
    server: client.server,
  });

  return new Promise((resolve) => {
    client.socket.timeout(TIMEOUT).emit(
      "yjs:update",
      update,
      (error, response) => {
        if (error || !response?.success) {
          failedUpdates++;
        } else {
          successfulUpdates++;
        }

        resolve();
      }
    );
  });
}

function printLatency(label, values) {
  console.log(`\n${label}`);

  if (!values.length) {
    console.log("No latency samples received");
    return;
  }

  console.log(
    `Average: ${average(values).toFixed(2)} ms`
  );

  console.log(
    `P50: ${percentile(values, 50).toFixed(2)} ms`
  );

  console.log(
    `P95: ${percentile(values, 95).toFixed(2)} ms`
  );

  console.log(
    `P99: ${percentile(values, 99).toFixed(2)} ms`
  );

  console.log(
    `Maximum: ${Math.max(...values).toFixed(2)} ms`
  );
}

async function runTest() {
  if (
    !Number.isInteger(TOTAL_USERS) ||
    TOTAL_USERS < 2 ||
    TOTAL_USERS > 500
  ) {
    throw new Error("Choose between 2 and 500 users");
  }

  console.log("\n================================");
  console.log(" COLLABBOARD LOAD TEST");
  console.log("================================");
  console.log(`Users: ${TOTAL_USERS}`);
  console.log(`Board: ${BOARD_ID}`);
  console.log(`Servers: ${SERVERS.join(", ")}`);

  const connectionStart = performance.now();

  await Promise.all(
    Array.from(
      { length: TOTAL_USERS },
      (_, index) => createClient(index)
    )
  );

  const activeClients = clients.filter(
    (client) => client.ready && client.socket.connected
  );

  console.log("\nConnection results:");
  console.log(`Connected: ${activeClients.length}`);
  console.log(`Failed: ${failedConnections}`);

  console.log(
    `Connection time: ${
      (performance.now() - connectionStart).toFixed(2)
    } ms`
  );

  for (const server of SERVERS) {
    console.log(
      `${server}: ${
        activeClients.filter((c) => c.server === server).length
      } users`
    );
  }

  if (activeClients.length < 2) {
    throw new Error("Not enough connected clients");
  }

  await sleep(1000);

  console.log("\nSending concurrent Yjs updates...");

  const testStart = performance.now();

  for (
    let sequence = 0;
    sequence < UPDATES_PER_USER;
    sequence++
  ) {
    await Promise.all(
      activeClients.map((client) =>
        sendUpdate(client, sequence)
      )
    );

    await sleep(200);
  }

  const expectedReceipts =
    activeClients.length *
    UPDATES_PER_USER *
    (activeClients.length - 1);

  const deadline = performance.now() + TIMEOUT;

  while (
    received.size < expectedReceipts &&
    performance.now() < deadline
  ) {
    await sleep(100);
  }

  const duration =
    (performance.now() - testStart) / 1000;

  const expectedKeys =
    activeClients.length * UPDATES_PER_USER;

  const synchronizedClients = activeClients.filter(
    (client) =>
      client.testData.size === expectedKeys &&
      [...sentUpdates.keys()].every(
        (key) => client.testData.has(key)
      )
  ).length;

  console.log("\n================================");
  console.log(" FINAL RESULTS");
  console.log("================================");

  console.log(`Requested users: ${TOTAL_USERS}`);
  console.log(`Connected users: ${activeClients.length}`);
  console.log(`Failed connections: ${failedConnections}`);
  console.log(`Unexpected disconnects: ${disconnects}`);
  console.log(`Successful updates: ${successfulUpdates}`);
  console.log(`Failed updates: ${failedUpdates}`);
  console.log(`Expected deliveries: ${expectedReceipts}`);
  console.log(`Actual deliveries: ${received.size}`);

  console.log(
    `Delivery rate: ${
      ((received.size / expectedReceipts) * 100).toFixed(2)
    }%`
  );

  console.log(
    `Synchronized clients: ${synchronizedClients}/${activeClients.length}`
  );

  console.log(`Test duration: ${duration.toFixed(2)} s`);

  printLatency("Overall synchronization latency", latencies);

  printLatency(
    "Cross-server synchronization latency",
    crossServerLatencies
  );

  const passed =
    activeClients.length === TOTAL_USERS &&
    failedConnections === 0 &&
    failedUpdates === 0 &&
    disconnects === 0 &&
    received.size === expectedReceipts &&
    synchronizedClients === TOTAL_USERS &&
    crossServerLatencies.length > 0;

  console.log(
    `\nSynchronization test: ${passed ? "PASSED" : "FAILED"}`
  );

  console.log(
    `P95 <= 100 ms target: ${
      latencies.length &&
      percentile(latencies, 95) <= 100
        ? "PASSED"
        : "FAILED"
    }`
  );

  console.log("================================\n");

  if (!passed) process.exitCode = 1;
}

runTest()
  .catch((error) => {
    console.error("Load test failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const client of clients) {
      client.socket.disconnect();
      client.doc.destroy();
    }
  });
