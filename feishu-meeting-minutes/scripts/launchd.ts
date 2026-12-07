import { mkdirSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { loadConfig, missingConfig } from '../src/config.ts';
const label = 'com.fiora.meeting-minutes-agent';
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const file = join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
const domain = `gui/${process.getuid!()}`;
const xml = (x: string) =>
  x.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
try {
  if (process.argv[2] === 'remove') {
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${label}`], { stdio: 'pipe' });
    } catch {}
    if (existsSync(file)) unlinkSync(file);
    console.log('已移除自启动，配置和数据保留。');
  } else if (process.argv[2] === 'install') {
    const missing = missingConfig(loadConfig(root));
    if (missing.length) throw new Error('配置未齐全：' + missing.join('、'));
    mkdirSync(join(root, 'logs'), { recursive: true, mode: 0o700 });
    mkdirSync(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
    const plist = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(join(root, 'src/main.ts'))}</string></array><key>WorkingDirectory</key><string>${xml(root)}</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>15</integer><key>Umask</key><integer>63</integer><key>StandardOutPath</key><string>${xml(join(root, 'logs/launchd.out.log'))}</string><key>StandardErrorPath</key><string>${xml(join(root, 'logs/launchd.err.log'))}</string></dict></plist>`;
    writeFileSync(file, plist, { mode: 0o600 });
    execFileSync('plutil', ['-lint', file], { stdio: 'inherit' });
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${label}`], { stdio: 'pipe' });
    } catch {}
    execFileSync('launchctl', ['bootstrap', domain, file], { stdio: 'inherit' });
    console.log('已安装独立服务：' + label);
  } else throw new Error('使用 install 或 remove');
} catch (e) {
  console.error(e instanceof Error ? e.message : '安装失败');
  process.exitCode = 1;
}
