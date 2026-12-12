import { pool } from './db';
import { generateMonitoring, deliverMonitoring } from './monitoring';

let timer: NodeJS.Timeout | undefined;
let stopping = false;
let running = false;

async function tick() {
  running = true;
  try {
    await generateMonitoring();
    if (!stopping) await deliverMonitoring();
  } catch (error) {
    console.error('Monitoring cycle failed', error instanceof Error ? error.message : error);
  } finally {
    running = false;
    if (stopping) await pool.end();
    else timer = setTimeout(tick,60_000);
  }
}

function stop() {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer);
  if (!running) void pool.end();
}
process.on('SIGINT',stop);
process.on('SIGTERM',stop);
if (process.argv.includes('--once')) {
  generateMonitoring().then(() => deliverMonitoring()).catch(error => {
    console.error(error);
    process.exitCode=1;
  }).finally(() => pool.end());
} else void tick();
