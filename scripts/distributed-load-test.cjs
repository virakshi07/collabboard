const { fork } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const { io } = require("socket.io-client");
const Y = require("yjs");

const TOTAL_USERS = Number(process.argv[2] || 100);
const WORKER_COUNT = 4;
const UPDATES_PER_USER = 5;
const TIMEOUT = 30000;

const SERVERS = [
  "http://localhost:3001",
  "http://localhost:3002",
];

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

const now = () =>
  performance.timeOrigin + performance.now();

function percentile(values, p) {
  if (!values.length) return 0;

  const sorted = [...values].sort((a, b) => a - b);

  return sorted[
    Math.max(
      0,
      Math.ceil((p / 100) * sorted.length) - 1
    )
  ];
}

function average(values) {
  if (!values.length) return 0;

  return (
    values.reduce((sum, value) => sum + value, 0) /
    values.length
  );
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
    `Maximum: ${values.reduce(
      (max, value) => Math.max(max, value),
      0
    ).toFixed(2)} ms`
  );
}

// ========================================
// WORKER PROCESS
// ========================================

async function runWorker() {
  const clients = [];
  const latencies = [];
  const crossServerLatencies = [];
  const received = new Set();
  const sentTimes = new Map();
  const receiptTimes = new Map();

  let boardId;
  let totalUsers;

  let failedConnections = 0;
  let successfulUpdates = 0;
  let failedUpdates = 0;
  let disconnects = 0;
  let cleaningUp = false;

  function createClient(index) {
    return new Promise((resolve) => {
      const server =
        SERVERS[index % SERVERS.length];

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
        const receiptTime = now();

        for (const key of event.keysChanged) {
          const data = testData.get(key);

          if (
            !data ||
            !Number.isInteger(data.user) ||
            data.user === index
          ) {
            continue;
          }

          const receiptId = `${index}:${key}`;

          if (received.has(receiptId)) continue;

          received.add(receiptId);

          receiptTimes.set(receiptId, {
            key,
            time: receiptTime,
            receiverServer: server,
            senderServer:
              SERVERS[data.user % SERVERS.length],
          });
        }
      });

      socket.on("connect", () => {
        socket.emit("board:join", boardId);
      });

      socket.on("yjs:sync", (update) => {
        Y.applyUpdate(
          doc,
          new Uint8Array(update)
        );

        finish(true);
      });

      socket.on("yjs:update", (update) => {
        Y.applyUpdate(
          doc,
          new Uint8Array(update)
        );
      });

      socket.on("connect_error", () => {
        finish(false);
      });

      socket.on("board:error", (error) => {
        console.error("Board error:", error);

        if (!settled) finish(false);
      });

      socket.on("disconnect", () => {
        if (client.ready && !cleaningUp) {
          disconnects++;
        }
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

    const stateVector =
      Y.encodeStateVector(client.doc);

    client.testData.set(key, {
      user: client.index,
      sequence,
      timestamp: Date.now(),
    });

    const update = Y.encodeStateAsUpdate(
      client.doc,
      stateVector
    );

    return new Promise((resolve) => {
      sentTimes.set(key, now());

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

  function cleanup() {
    cleaningUp = true;

    for (const client of clients) {
      client.socket.disconnect();
      client.doc.destroy();
    }
  }

  process.on("disconnect", () => {
    cleanup();
    process.exit(0);
  });

  process.on("message", async (message) => {
    try {
      // Connect assigned clients.
      if (message.type === "init") {
        boardId = message.boardId;
        totalUsers = message.totalUsers;

        await Promise.all(
          message.indices.map(createClient)
        );

        const activeClients = clients.filter(
          (client) =>
            client.ready &&
            client.socket.connected
        );

        process.send({
          type: "ready",
          connected: activeClients.length,
          failedConnections,
          serverCounts: SERVERS.map(
            (server) =>
              activeClients.filter(
                (client) => client.server === server
              ).length
          ),
        });
      }

      // Send one concurrent round.
      if (message.type === "round") {
        const delay = message.startAt - now();

        if (delay > 0) {
          await sleep(delay);
        }

        const activeClients = clients.filter(
          (client) => client.ready
        );

        await Promise.all(
          activeClients.map((client) =>
            sendUpdate(client, message.sequence)
          )
        );

        process.send({
          type: "round-complete",
          sequence: message.sequence,
        });
      }

      // Collect delivery and synchronization results.
      if (message.type === "collect") {
        const activeClients = clients.filter(
          (client) => client.ready
        );

        const expectedReceipts =
          activeClients.length *
          UPDATES_PER_USER *
          (totalUsers - 1);

        const deadline = now() + TIMEOUT;

        while (
          received.size < expectedReceipts &&
          now() < deadline
        ) {
          await sleep(100);
        }

        let synchronizedClients = 0;

        for (const client of activeClients) {
          let synchronized =
            client.testData.size ===
            totalUsers * UPDATES_PER_USER;

          for (
            let user = 0;
            user < totalUsers && synchronized;
            user++
          ) {
            for (
              let sequence = 0;
              sequence < UPDATES_PER_USER;
              sequence++
            ) {
              const data = client.testData.get(
                `${user}-${sequence}`
              );

              if (
                !data ||
                data.user !== user ||
                data.sequence !== sequence
              ) {
                synchronized = false;
                break;
              }
            }
          }

          if (synchronized) {
            synchronizedClients++;
          }
        }

        process.send({
          type: "results",
          connected: activeClients.length,
          failedConnections,
          successfulUpdates,
          failedUpdates,
          disconnects,
          synchronizedClients,
          actualDeliveries: received.size,
          sentTimes: [...sentTimes.entries()],
          receiptTimes: [...receiptTimes.values()],
        });
      }

      if (message.type === "shutdown") {
        cleanup();
        process.exit(0);
      }
    } catch (error) {
      process.send({
        type: "worker-error",
        message: error.message,
      });
    }
  });
}

// ========================================
// MAIN CONTROLLER
// ========================================

async function runController() {
  if (
    !Number.isInteger(TOTAL_USERS) ||
    TOTAL_USERS < 4 ||
    TOTAL_USERS > 500
  ) {
    throw new Error(
      "Choose between 4 and 500 users"
    );
  }

  const BOARD_ID = `loadtest-${Date.now()}`;

  const workers = [];

  function request(worker, message, expectedType) {
    return new Promise((resolve, reject) => {
      let timer;

      function cleanup() {
        clearTimeout(timer);

        worker.off("message", onMessage);
        worker.off("error", onError);
        worker.off("exit", onExit);
      }

      function onError(error) {
        cleanup();
        reject(error);
      }

      function onExit(code) {
        cleanup();

        reject(
          new Error(
            `Worker exited unexpectedly: ${code}`
          )
        );
      }

      function onMessage(response) {
        if (response.type === "worker-error") {
          cleanup();

          reject(new Error(response.message));

          return;
        }

        if (response.type !== expectedType) return;

        cleanup();

        resolve(response);
      }

      worker.on("message", onMessage);
      worker.on("error", onError);
      worker.on("exit", onExit);

      timer = setTimeout(() => {
        cleanup();

        reject(
          new Error(
            `Worker timed out: ${expectedType}`
          )
        );
      }, TIMEOUT + 10000);

      worker.send(message, (error) => {
        if (error) onError(error);
      });
    });
  }

  console.log("\n================================");
  console.log(" COLLABBOARD DISTRIBUTED LOAD TEST");
  console.log("================================");

  console.log(`Users: ${TOTAL_USERS}`);
  console.log(`Workers: ${WORKER_COUNT}`);
  console.log(`Board: ${BOARD_ID}`);
  console.log(`Servers: ${SERVERS.join(", ")}`);

  try {
    for (let i = 0; i < WORKER_COUNT; i++) {
      const worker = fork(
        __filename,
        ["--worker"],
        {
          stdio: [
            "inherit",
            "inherit",
            "inherit",
            "ipc",
          ],
        }
      );

      workers.push(worker);
    }

    const assignments = Array.from(
      { length: WORKER_COUNT },
      () => []
    );

    for (let i = 0; i < TOTAL_USERS; i++) {
      const workerIndex = Math.floor(
        (i * WORKER_COUNT) / TOTAL_USERS
      );

      assignments[workerIndex].push(i);
    }

    const connectionStart = performance.now();

    const readyResults = await Promise.all(
      workers.map((worker, index) =>
        request(
          worker,
          {
            type: "init",
            boardId: BOARD_ID,
            totalUsers: TOTAL_USERS,
            indices: assignments[index],
          },
          "ready"
        )
      )
    );

    const connected = readyResults.reduce(
      (sum, result) => sum + result.connected,
      0
    );

    const failedConnections = readyResults.reduce(
      (sum, result) =>
        sum + result.failedConnections,
      0
    );

    console.log("\nConnection results:");

    console.log(`Connected: ${connected}`);

    console.log(`Failed: ${failedConnections}`);

    console.log(
      `Connection time: ${(
        performance.now() - connectionStart
      ).toFixed(2)} ms`
    );

    readyResults.forEach((result, index) => {
      console.log(
        `Worker ${index + 1}: ` +
        `${result.connected} users`
      );
    });

    SERVERS.forEach((server, index) => {
      const count = readyResults.reduce(
        (sum, result) =>
          sum + result.serverCounts[index],
        0
      );

      console.log(`${server}: ${count} users`);
    });

    if (connected !== TOTAL_USERS) {
      throw new Error(
        "Not all requested clients connected"
      );
    }

    await sleep(1000);

    console.log(
      "\nSending concurrent Yjs updates..."
    );

    const testStart = performance.now();

    // All workers send each round together.
    for (
      let sequence = 0;
      sequence < UPDATES_PER_USER;
      sequence++
    ) {
      const startAt = now() + 50;

      await Promise.all(
        workers.map((worker) =>
          request(
            worker,
            {
              type: "round",
              sequence,
              startAt,
            },
            "round-complete"
          )
        )
      );

      await sleep(200);
    }

    const results = await Promise.all(
      workers.map((worker) =>
        request(
          worker,
          { type: "collect" },
          "results"
        )
      )
    );

    const duration =
      (performance.now() - testStart) / 1000;

    const sentTimes = new Map();

    for (const result of results) {
      for (const [key, time] of result.sentTimes) {
        sentTimes.set(key, time);
      }
    }

    const latencies = [];
    const crossServerLatencies = [];

    let invalidLatencySamples = 0;

    for (const result of results) {
      for (const receipt of result.receiptTimes) {
        const sentTime = sentTimes.get(receipt.key);

        if (sentTime === undefined) {
          invalidLatencySamples++;
          continue;
        }

        const latency = receipt.time - sentTime;

        if (
          !Number.isFinite(latency) ||
          latency < 0
        ) {
          invalidLatencySamples++;
          continue;
        }

        latencies.push(latency);

        if (
          receipt.senderServer !==
          receipt.receiverServer
        ) {
          crossServerLatencies.push(latency);
        }
      }
    }

    const sum = (key) =>
      results.reduce(
        (total, result) => total + result[key],
        0
      );

    const successfulUpdates =
      sum("successfulUpdates");

    const failedUpdates =
      sum("failedUpdates");

    const disconnects =
      sum("disconnects");

    const synchronizedClients =
      sum("synchronizedClients");

    const actualDeliveries =
      sum("actualDeliveries");

    const expectedDeliveries =
      TOTAL_USERS *
      UPDATES_PER_USER *
      (TOTAL_USERS - 1);

    const expectedUpdates =
      TOTAL_USERS * UPDATES_PER_USER;

    const deliveryRate =
      (actualDeliveries / expectedDeliveries) *
      100;

    console.log("\n================================");
    console.log(" FINAL RESULTS");
    console.log("================================");

    console.log(
      `Requested users: ${TOTAL_USERS}`
    );

    console.log(
      `Connected users: ${connected}`
    );

    console.log(
      `Failed connections: ${failedConnections}`
    );

    console.log(
      `Unexpected disconnects: ${disconnects}`
    );

    console.log(
      `Successful updates: ${successfulUpdates}`
    );

    console.log(
      `Failed updates: ${failedUpdates}`
    );

    console.log(
      `Expected deliveries: ${expectedDeliveries}`
    );

    console.log(
      `Actual deliveries: ${actualDeliveries}`
    );

    console.log(
      `Delivery rate: ${deliveryRate.toFixed(2)}%`
    );

    console.log(
      `Synchronized clients: ` +
      `${synchronizedClients}/${TOTAL_USERS}`
    );

    console.log(
      `Latency samples: ${latencies.length}`
    );

    console.log(
      `Invalid latency samples: ` +
      `${invalidLatencySamples}`
    );

    console.log(
      `Test duration: ${duration.toFixed(2)} s`
    );

    printLatency(
      "Overall synchronization latency",
      latencies
    );

    printLatency(
      "Cross-server synchronization latency",
      crossServerLatencies
    );

    const passed =
      connected === TOTAL_USERS &&
      failedConnections === 0 &&
      disconnects === 0 &&
      successfulUpdates === expectedUpdates &&
      failedUpdates === 0 &&
      actualDeliveries === expectedDeliveries &&
      synchronizedClients === TOTAL_USERS &&
      invalidLatencySamples === 0 &&
      latencies.length === expectedDeliveries &&
      crossServerLatencies.length > 0;

    const latencyPassed =
      passed &&
      percentile(latencies, 95) <= 100;

    console.log(
      `\nSynchronization test: ${
        passed ? "PASSED" : "FAILED"
      }`
    );

    console.log(
      `P95 <= 100 ms target: ${
        latencyPassed ? "PASSED" : "FAILED"
      }`
    );

    console.log("================================\n");

    if (!passed || !latencyPassed) {
      process.exitCode = 1;
    }
  } finally {
    for (const worker of workers) {
      if (worker.connected) {
        worker.send({ type: "shutdown" });
      } else {
        worker.kill();
      }
    }
  }
}

if (process.argv.includes("--worker")) {
  runWorker().catch((error) => {
    console.error("Worker failed:", error.message);
    process.exit(1);
  });
} else {
  runController().catch((error) => {
    console.error(
      "Load test failed:",
      error.message
    );

    process.exitCode = 1;
  });
}