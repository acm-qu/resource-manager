import os from 'node:os';
import path from 'node:path';

export const HOME = os.homedir();
export const SHARED_DIR = process.env.RM_SHARED_DIR || path.join(HOME, 'apps/resource-manager/shared');
export const STATE_FILE = path.join(SHARED_DIR, 'state.json');
export const PAUSED_FILE = path.join(SHARED_DIR, 'paused.pids'); // one pid per line; supervise.sh resumes them
export const SOCKET_PATH = path.join(SHARED_DIR, 'gov.sock');

export const TICK_MS = 1000;
export const OFFICIAL_EVERY_MS = 10_000;     // cPanel usage poll (calibration + near-miss detection)
export const DISCOVER_EVERY_MS = 5 * 60_000; // app registry refresh
export const CLK_TCK = 100;                  // getconf CLK_TCK on the server
