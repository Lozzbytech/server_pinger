const levels = { ERROR: 0, WARN: 1, INFO: 2, DEBUG: 3 };
const currentLevel = levels[(process.env.LOG_LEVEL || 'INFO').toUpperCase()] ?? levels.INFO;

function format(level, msg, meta) {
  const ts = new Date().toISOString();
  const base = `[${ts}] [${level}] ${msg}`;
  return meta ? `${base} ${JSON.stringify(meta)}` : base;
}

module.exports = {
  info: (msg, meta) => { if (currentLevel >= levels.INFO) console.log(format('INFO', msg, meta)); },
  warn: (msg, meta) => { if (currentLevel >= levels.WARN) console.warn(format('WARN', msg, meta)); },
  error: (msg, meta) => { if (currentLevel >= levels.ERROR) console.error(format('ERROR', msg, meta)); },
  debug: (msg, meta) => { if (currentLevel >= levels.DEBUG) console.log(format('DEBUG', msg, meta)); },
};
