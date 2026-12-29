// src/utils/index.js
// Utility functions

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function formatDate(date) {
  return new Date(date).toLocaleDateString('fa-IR');
}

export function formatTime(date) {
  return new Date(date).toLocaleTimeString('fa-IR');
}

export function truncate(str, length = 100) {
  if (!str) return '';
  return str.length > length ? str.substring(0, length) + '...' : str;
}

export function sanitizeInput(str) {
  if (!str) return '';
  return str.replace(/[<>]/g, '');
}

export default {
  sleep,
  formatDate,
  formatTime,
  truncate,
  sanitizeInput,
};