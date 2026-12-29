// Development startup script with shorter timeout for API test
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Set environment to skip API test
process.env.SKIP_API_TEST = 'true';

const server = spawn('node', ['src/server.js'], {
  cwd: __dirname,
  env: process.env,
  stdio: 'inherit'
});

server.on('error', (err) => {
  console.error('❌ Failed to start server:', err.message);
  process.exit(1);
});

server.on('exit', (code) => {
  console.log(`\n🛑 Server exited with code: ${code}`);
  process.exit(code);
});

// Graceful shutdown
process.on('SIGINT', () => {
  server.kill('SIGINT');
});

process.on('SIGTERM', () => {
  server.kill('SIGTERM');
});
