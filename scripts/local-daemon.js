import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = process.cwd();
const runtimeDir = path.join(root, 'runtime');
const pidFile = path.join(runtimeDir, 'bot.pid');
const outFile = path.join(runtimeDir, 'bot.out.log');
const errFile = path.join(runtimeDir, 'bot.err.log');
const command = process.argv[2];

fs.mkdirSync(runtimeDir, { recursive: true });

switch (command) {
  case 'start':
    start();
    break;
  case 'stop':
    stop();
    break;
  case 'restart':
    stop({ quiet: true });
    start();
    break;
  case 'status':
    status();
    break;
  case 'logs':
    logs();
    break;
  default:
    console.log('Usage: node scripts/local-daemon.js start|stop|restart|status|logs');
    process.exitCode = 1;
}

function start() {
  const pid = readPid();
  if (pid && isRunning(pid)) {
    console.log(`机器人已在后台运行，PID ${pid}`);
    return;
  }

  const out = fs.openSync(outFile, 'a');
  const err = fs.openSync(errFile, 'a');
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: root,
    detached: true,
    stdio: ['ignore', out, err],
    env: process.env,
  });

  child.unref();
  fs.writeFileSync(pidFile, String(child.pid));
  console.log(`机器人已后台启动，PID ${child.pid}`);
  console.log(`日志：${outFile}`);
}

function stop(options = {}) {
  const pid = readPid();
  if (!pid) {
    if (!options.quiet) console.log('未找到后台运行的机器人。');
    return;
  }

  if (!isRunning(pid)) {
    fs.rmSync(pidFile, { force: true });
    if (!options.quiet) console.log('机器人进程已不在运行。');
    return;
  }

  process.kill(pid, 'SIGTERM');
  fs.rmSync(pidFile, { force: true });
  if (!options.quiet) console.log(`已停止机器人，PID ${pid}`);
}

function status() {
  const pid = readPid();
  if (pid && isRunning(pid)) {
    console.log(`运行中，PID ${pid}`);
    return;
  }
  console.log('未运行');
}

function logs() {
  console.log('stdout:');
  console.log(readTail(outFile));
  console.log('\nstderr:');
  console.log(readTail(errFile));
}

function readPid() {
  if (!fs.existsSync(pidFile)) return null;
  const value = Number(fs.readFileSync(pidFile, 'utf8').trim());
  return Number.isFinite(value) ? value : null;
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readTail(file) {
  if (!fs.existsSync(file)) return '';
  const content = fs.readFileSync(file, 'utf8');
  return content.split('\n').slice(-80).join('\n').trim();
}
