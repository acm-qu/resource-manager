// Shared vocabulary for the governor, the API and the dashboard.
// Base units: cpu = % of one core, mem = bytes, io = bytes read + written/s, iops = disk operations/s,
// procs = threads (CloudLinux's NPROC counts threads), ep = concurrent requests.
export const RESOURCES = ['cpu', 'mem', 'io', 'iops', 'procs', 'ep'];

export const RESOURCE_LABELS = {
  cpu: 'CPU', mem: 'Memory', io: 'Disk I/O', iops: 'IOPS', procs: 'Processes (threads)', ep: 'Entry processes',
};

// Fallback account limits (measured on the ACM account); replaced by cPanel's numbers at runtime.
export const DEFAULT_LIMITS = {
  cpu: 400, mem: 4 * 1024 ** 3, io: 30 * 1024 ** 2, iops: 4096, procs: 200, ep: 150,
};

export const DEFAULT_TARGETS = { io: 90, iops: 85, cpu: 85, mem: 75, procs: 80, ep: 80 };

export const MODES = ['observe', 'soft', 'hard'];
export const PRIORITIES = ['interactive', 'bulk'];
