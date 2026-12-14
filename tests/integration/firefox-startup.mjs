// Launcher Linux da prova sintética VEN-05B.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readlinkSync, readSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [firefox, mode] = process.argv.slice(2);
const startupTimeout = 25_000;
const profile = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), "ven05b-firefox."));
const log = join(profile, "firefox.log");
const metadata = join(profile, "WebDriverBiDiServer.json");
const interrupted = new AbortController();
process.once("SIGINT", () => interrupted.abort(new Error("Interrompido por SIGINT")));
process.once("SIGTERM", () => interrupted.abort(new Error("Interrompido por SIGTERM")));

function read(path) {
  try { return readFileSync(path, "utf8"); } catch { return ""; }
}

function browserLog() {
  const fd = openSync(log, "r");
  try {
    const bytes = Buffer.alloc(16 * 1024);
    const size = readSync(fd, bytes);
    return bytes.toString("utf8", 0, size);
  } finally {
    closeSync(fd);
  }
}

function run(command, args) {
  return spawnSync(command, args, { encoding: "utf8", timeout: 500 }).stdout ?? "";
}

function endpoint(host, port) {
  if (host === "::1") host = "[::1]";
  if (["127.0.0.1", "[::1]"].includes(host) && Number.isInteger(port) && port > 0 && port <= 65535) {
    return { host, port, address: `${host}:${port}` };
  }
}

function announcedEndpoint(output) {
  const match = /^WebDriver BiDi listening on ws:\/\/(127\.0\.0\.1|\[::1\]):(\d{1,5})[ \t]*\r?$/m.exec(output);
  if (match) return endpoint(match[1], Number(match[2]));
}

function publishedEndpoint() {
  const json = read(metadata);
  if (!json) return;
  // O Firefox 161 grava estes campos após registrar /session.
  const { ws_host, ws_port } = JSON.parse(json);
  const published = endpoint(ws_host, ws_port);
  if (!published) throw new Error("O arquivo BiDi do perfil contém um endpoint inválido");
  return published;
}

function listeners() {
  return run("ss", ["-H", "-ltnp"]).split("\n");
}

function ownsSocket(lines, address, pid) {
  return lines.some(line => line.trim().split(/\s+/)[3] === address && line.includes(`pid=${pid},`));
}

function diagnostic(stage, pid, elapsed) {
  const rows = run("ps", ["-eo", "pid=,ppid=,pgid=,state=,rss=,wchan:24=,comm="])
    .trim().split("\n").map(line => line.trim().split(/\s+/));
  const browser = rows.filter(row => row[2] === String(pid)).slice(0, 24);
  const browserPids = new Set(browser.map(row => row[0]));
  const sockets = listeners().flatMap(line => {
    const address = line.trim().split(/\s+/)[3];
    if (!/^(127\.0\.0\.1|\[::1\]):\d+$/.test(address ?? "")) return [];
    return [...line.matchAll(/pid=(\d+),/g)]
      .filter(match => browserPids.has(match[1])).map(match => `${address} PID ${match[1]}`);
  });
  const output = browserLog();
  const filesystem = statfsSync(profile);
  const cpuTicks = pid => {
    const stat = read(`/proc/${pid}/stat`);
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return [fields[11], fields[12]];
  };
  const namespace = name => {
    try { return readlinkSync(`/proc/${pid}/ns/${name}`); } catch { return "indisponível"; }
  };
  console.log("Firefox bootstrap", JSON.stringify({
    stage, elapsedMs: Math.round(elapsed()), pid,
    columns: "PID PPID PGID estado RSS-KiB espera comando CPU-ticks-usuário CPU-ticks-kernel",
    processes: browser.map(row => [...row.slice(0, 6), row.slice(6).join(" "), ...cpuTicks(row[0])]),
    sockets, chromiumProcesses: rows.filter(row => /^(chrome|chromium|headless_shell)$/.test(row[6] ?? "")).length,
    profile: { present: existsSync(profile), prefs: existsSync(join(profile, "prefs.js")),
      lock: existsSync(join(profile, ".parentlock")), metadata: existsSync(metadata) },
    log: { initialBytesRead: Buffer.byteLength(output),
      headless: output.includes("You are running in headless mode"),
      namespaceEPERM: output.includes("unshare(CLONE_NEWPID): EPERM"),
      announced: Boolean(announcedEndpoint(output)),
      announcementLines: output.match(/WebDriver BiDi listening on/g)?.length ?? 0,
      remoteAgentLines: output.match(/RemoteAgent|WebDriver BiDi/g)?.length ?? 0 },
    load: read("/proc/loadavg").split(" ").slice(0, 3),
    memory: read("/proc/meminfo").match(/^MemAvailable:.*$/m)?.[0],
    freeMiB: Math.floor(filesystem.bavail * filesystem.bsize / 2 ** 20),
    pressure: Object.fromEntries(["cpu", "memory", "io"].map(name => [name, read(`/proc/pressure/${name}`).split("\n")[0]])),
    namespaces: { pid: namespace("pid"), user: namespace("user") },
    security: read(`/proc/${pid}/status`).match(/^(?:NoNewPrivs|Seccomp):.*$/gm),
    cgroup: Object.fromEntries(["cpu.max", "memory.max", "pids.max"].map(name => {
      const group = read(`/proc/${pid}/cgroup`).match(/^0::(\/.*)$/m)?.[1];
      return [name, group && read(join("/sys/fs/cgroup", group, name)).trim()];
    })),
  }));
}

function watch(child) {
  return new Promise(resolve => {
    child.once("error", error => resolve({ error: error.code }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function stop(browser, exited) {
  if (!browser?.pid) return;
  const signalGroup = signal => {
    try { process.kill(-browser.pid, signal); } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  };
  signalGroup("SIGTERM");
  await Promise.race([exited, delay(5_000, undefined, { ref: false })]);
  signalGroup("SIGKILL");
  const status = await Promise.race([exited, delay(1_000, undefined, { ref: false })]);
  if (!status) {
    browser.unref();
    throw new Error("Firefox ainda presente após o prazo de encerramento");
  }
  console.log("Firefox encerrado", JSON.stringify(status));
}

let browser, exited, result, client;
const elapsed = () => performance.now() - started;
let started;
try {
  if (mode !== undefined && mode !== "--startup-only") throw new Error("Modo inválido");
  const logFd = openSync(log, "w", 0o600);
  try {
    const launchedAt = new Date().toISOString();
    started = performance.now();
    browser = spawn(firefox, ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0", "about:blank"], {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, MOZ_HEADLESS_WIDTH: process.env.MOZ_HEADLESS_WIDTH ?? "1440",
        MOZ_HEADLESS_HEIGHT: process.env.MOZ_HEADLESS_HEIGHT ?? "960" },
    });
    exited = watch(browser).then(value => { result = value; return value; });
    console.log(`Firefox lançado em ${launchedAt} · PID ${browser.pid} · PPID ${process.pid}`);
  } finally {
    closeSync(logFd);
  }

  const samples = [1_000, 5_000, 10_000, 15_000, 20_000];
  let owned;
  while (elapsed() < startupTimeout) {
    interrupted.signal.throwIfAborted();
    if (result) throw new Error(`Firefox encerrou antes do BiDi: ${JSON.stringify(result)}`);
    const published = publishedEndpoint();
    const announced = announcedEndpoint(browserLog());
    if (published && announced && published.address !== announced.address) {
      throw new Error("O arquivo do perfil e o anúncio BiDi divergem");
    }
    const candidate = published ?? announced;
    if (candidate && ownsSocket(listeners(), candidate.address, browser.pid) && elapsed() < startupTimeout) {
      owned = candidate;
      console.log(`BiDi em ${owned.address} · PID ${browser.pid} · ${Math.round(elapsed())} ms · ${published ? "arquivo do perfil" : "anúncio stderr"}`);
      break;
    }
    if (elapsed() >= samples[0]) {
      samples.shift();
      diagnostic("aguardando", browser.pid, elapsed);
    }
    await delay(Math.max(0, Math.min(200, startupTimeout - elapsed())), undefined, { signal: interrupted.signal });
  }
  if (!owned) throw new Error(`Firefox (PID ${browser.pid}) sem endpoint BiDi próprio no prazo de ${startupTimeout} ms`);
  diagnostic("endpoint verificado", browser.pid, elapsed);
  interrupted.signal.throwIfAborted();
  client = spawn(process.execPath, ["tests/integration/sales-print-firefox.mjs", ...(mode ? [mode] : [])], {
    stdio: "inherit",
    signal: interrupted.signal,
    env: { ...process.env, VEN05B_FIREFOX_BIDI_HOST: owned.host, VEN05B_FIREFOX_BIDI_PORT: String(owned.port) },
  });
  const status = await watch(client);
  interrupted.signal.throwIfAborted();
  if (status.code !== 0) throw new Error(`Cliente BiDi encerrou: ${JSON.stringify(status)}`);
} catch (error) {
  console.error(error.message);
  if (browser?.pid) diagnostic(client ? "falha após endpoint" : "falha antes do handshake", browser.pid, elapsed);
  process.exitCode = 1;
} finally {
  try {
    await stop(browser, exited);
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
