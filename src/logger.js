// src/services/logger.js
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.join(__dirname, '../../logs');

// Create logs directory if it doesn't exist
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

const LOG_FILE = path.join(LOG_DIR, 'app.log');
const ERROR_LOG_FILE = path.join(LOG_DIR, 'error.log');

// Log levels
const LEVELS = {
  ERROR: 0,
  WARN: 1,
  INFO: 2,
  DEBUG: 3,
};

const CURRENT_LEVEL = process.env.LOG_LEVEL || 'info';
const LEVEL = LEVELS[CURRENT_LEVEL.toUpperCase()] || LEVELS.INFO;

function getTimestamp() {
  return new Date().toISOString();
}

function writeLog(level, message, data = null) {
  const timestamp = getTimestamp();
  let logMessage = `[${timestamp}] [${level.toUpperCase()}] ${message}`;
  
  if (data) {
    if (data instanceof Error) {
      logMessage += `\n${data.stack || `${data.name}: ${data.message}`}`;
    } else if (typeof data === 'object') {
      try {
        logMessage += `\n${JSON.stringify(data, null, 2)}`;
      } catch {
        logMessage += `\n${String(data)}`;
      }
    } else {
      logMessage += `\n${String(data)}`;
    }
  }
  
  logMessage += '\n';
  
  // Write to console
  if (level === 'error') {
    console.error(logMessage);
  } else {
    console.log(logMessage);
  }
  
  // Write to file (async)
  try {
    const logFile = level === 'error' ? ERROR_LOG_FILE : LOG_FILE;
    fs.appendFileSync(logFile, logMessage);
  } catch (err) {
    // Silently fail if can't write to file
  }
}

// ── Logger with rotation support ──────────────────────────────────────
// Optional: Add log rotation to prevent unlimited growth

/**
 * Get the current log file size
 */
export function getLogSize() {
  try {
    const stats = fs.statSync(LOG_FILE);
    return stats.size;
  } catch {
    return 0;
  }
}

/**
 * Rotate logs if they exceed max size (default: 10MB)
 */
export function rotateLogsIfNeeded(maxSizeMB = 10) {
  const maxSize = maxSizeMB * 1024 * 1024;
  const currentSize = getLogSize();
  
  if (currentSize > maxSize) {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const archivePath = path.join(LOG_DIR, `app-${timestamp}.log`);
    
    try {
      fs.renameSync(LOG_FILE, archivePath);
      // Keep only last 5 rotated logs
      const files = fs.readdirSync(LOG_DIR)
        .filter(f => f.startsWith('app-') && f.endsWith('.log'))
        .sort()
        .reverse();
      
      if (files.length > 5) {
        files.slice(5).forEach(f => {
          fs.unlinkSync(path.join(LOG_DIR, f));
        });
      }
      
      logger.info(`Log rotated: ${archivePath}`);
    } catch (err) {
      // If rotation fails, continue with append
      console.warn('Log rotation failed:', err);
    }
  }
}

// ── Logger implementation ─────────────────────────────────────────────

export const logger = {
  error: (message, data) => {
    if (LEVEL >= LEVELS.ERROR) writeLog('error', message, data);
  },
  warn: (message, data) => {
    if (LEVEL >= LEVELS.WARN) writeLog('warn', message, data);
  },
  info: (message, data) => {
    if (LEVEL >= LEVELS.INFO) writeLog('info', message, data);
  },
  debug: (message, data) => {
    if (LEVEL >= LEVELS.DEBUG) writeLog('debug', message, data);
  },
  // Alias for compatibility
  log: (message, data) => logger.info(message, data),
  
  // ── Utility methods ──────────────────────────────────────────────────
  
  /**
   * Log HTTP request details
   */
  http: (req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const duration = Date.now() - start;
      const message = `${req.method} ${req.originalUrl} ${res.statusCode} ${duration}ms`;
      
      if (res.statusCode >= 400) {
        logger.error(message, {
          ip: req.ip,
          userAgent: req.get('user-agent'),
          referer: req.get('referer'),
        });
      } else {
        logger.info(message);
      }
    });
    next();
  },
  
  /**
   * Log performance metrics
   */
  performance: (operation, durationMs, metadata = {}) => {
    logger.debug(`Performance: ${operation}`, {
      duration: `${durationMs}ms`,
      ...metadata
    });
  },
  
  /**
   * Log database queries
   */
  query: (query, params = [], durationMs) => {
    if (LEVEL >= LEVELS.DEBUG) {
      logger.debug('Database Query', {
        query: query.substring(0, 200) + (query.length > 200 ? '...' : ''),
        params: params.length > 10 ? `${params.length} params` : params,
        duration: durationMs ? `${durationMs}ms` : undefined,
      });
    }
  },
  
  /**
   * Log API calls to external services
   */
  api: (service, endpoint, status, durationMs, metadata = {}) => {
    const level = status >= 400 ? 'error' : 'info';
    logger[level](`API Call: ${service}`, {
      endpoint,
      status,
      duration: `${durationMs}ms`,
      ...metadata
    });
  },
  
  /**
   * Log user actions with PII protection
   */
  userAction: (userId, action, metadata = {}) => {
    logger.info(`User Action: ${action}`, {
      userId: userId.substring(0, 8) + '...', // Partial for privacy
      ...metadata
    });
  },
  
  // ── Log rotation ─────────────────────────────────────────────────────
  
  /**
   * Check and rotate logs on startup
   */
  init: () => {
    try {
      rotateLogsIfNeeded(10); // 10MB max
      
      logger.info('Logger initialized', {
        level: CURRENT_LEVEL.toUpperCase(),
        logDir: LOG_DIR,
        logFile: LOG_FILE,
        errorFile: ERROR_LOG_FILE,
      });
    } catch (err) {
      console.warn('Logger initialization warning:', err.message);
    }
  },
};

// Auto-initialize on import
logger.init();

export default logger;