// src/support/socketSupport.js
// ════════════════════════════════════════════════════════════════
// Socket.io — سرویس چت بلادرنگ پشتیبانی
// رویدادها:
//   کلاینت → سرور:
//     join_ticket(ticketId)            — ورود به اتاق تیکت
//     leave_ticket(ticketId)           — خروج از اتاق
//     send_message({ticketId, body})   — ارسال پیام
//     typing({ticketId, isTyping})     — نشانگر تایپ
//     mark_read(ticketId)              — خواندن پیام‌ها
//   سرور → کلاینت:
//     new_message(message)             — پیام جدید
//     ticket_updated(ticket)           — وضعیت تیکت عوض شد
//     typing_indicator({from, isTyping})
//     support_stats(stats)             — آمار لحظه‌ای برای ادمین
//     online_users([userId])           — کاربران آنلاین
// ════════════════════════════════════════════════════════════════

import { verifyToken } from '../middleware/auth.js';

// Track online users: userId → Set<socketId>
const onlineUsers = new Map();

function getUserFromToken(token) {
  return verifyToken(token);
}

function trackOnline(userId, socketId, add = true) {
  if (!onlineUsers.has(userId)) onlineUsers.set(userId, new Set());
  if (add) {
    onlineUsers.get(userId).add(socketId);
  } else {
    onlineUsers.get(userId).delete(socketId);
    if (onlineUsers.get(userId).size === 0) onlineUsers.delete(userId);
  }
}

export function initSocketSupport(io, db) {
  // Auth middleware for Socket.io
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token
      || socket.handshake.headers?.authorization?.replace('Bearer ', '');

    if (!token) return next(new Error('احراز هویت لازم است'));

    const user = getUserFromToken(token);
    if (!user) return next(new Error('توکن نامعتبر'));

    socket.user = user;
    next();
  });

  io.on('connection', (socket) => {
    const { userId, id: uid, isAdmin, name, email } = socket.user;
    const uId = userId || uid;
    const userName = name || email?.split('@')[0] || 'کاربر';

    trackOnline(uId, socket.id, true);

    // Notify admins of online users update
    broadcastOnlineStatus(io);

    // ── Join a ticket room ────────────────────────────────────
    socket.on('join_ticket', (ticketId) => {
      if (!ticketId) return;

      // Security check: user can only join their own tickets (unless admin)
      const ticket = db.getTicket(ticketId);
      if (!ticket) return socket.emit('error', { message: 'تیکت یافت نشد' });
      if (!isAdmin && ticket.userId !== uId) return socket.emit('error', { message: 'دسترسی غیرمجاز' });

      socket.join(`ticket:${ticketId}`);
      socket.currentTicketId = ticketId;

      // Mark messages as read
      db.markMessagesRead(ticketId, isAdmin ? 'admin' : 'user');

      // Send history
      const messages = db.getMessages(ticketId, { limit: 100 });
      socket.emit('message_history', { ticketId, messages });

      // Update ticket to in_progress if admin joins an open ticket
      if (isAdmin && ticket.status === 'open') {
        db.updateTicketStatus(ticketId, 'in_progress', uId);
        io.to(`ticket:${ticketId}`).emit('ticket_updated', db.getTicket(ticketId));
        broadcastStats(io, db);
      }
    });

    // ── Leave ticket room ──────────────────────────────────────
    socket.on('leave_ticket', (ticketId) => {
      socket.leave(`ticket:${ticketId}`);
      socket.currentTicketId = null;
    });

    // ── Send message ──────────────────────────────────────────
    socket.on('send_message', ({ ticketId, body, attachmentUrl = null }) => {
      if (!ticketId || !body?.trim()) return;

      const ticket = db.getTicket(ticketId);
      if (!ticket) return socket.emit('error', { message: 'تیکت یافت نشد' });
      if (!isAdmin && ticket.userId !== uId) return socket.emit('error', { message: 'دسترسی غیرمجاز' });
      if (['resolved', 'closed'].includes(ticket.status) && !isAdmin) {
        return socket.emit('error', { message: 'تیکت بسته است' });
      }

      const msgId = db.addMessage({
        ticketId,
        senderId: uId,
        senderRole: isAdmin ? 'admin' : 'user',
        senderName: userName,
        body: body.trim().substring(0, 5000),
        attachmentUrl,
      });

      const message = {
        id: msgId,
        ticketId,
        senderId: uId,
        senderRole: isAdmin ? 'admin' : 'user',
        senderName: userName,
        body: body.trim(),
        attachmentUrl,
        isRead: 0,
        createdAt: new Date().toISOString(),
      };

      // Broadcast to everyone in the ticket room
      io.to(`ticket:${ticketId}`).emit('new_message', message);

      // Also notify user if they're not in the room (via personal room)
      if (isAdmin) {
        io.to(`user:${ticket.userId}`).emit('ticket_notification', {
          ticketId,
          subject: ticket.subject,
          preview: body.substring(0, 80),
        });
      }

      // Update admin stats
      broadcastStats(io, db);
    });

    // ── Typing indicator ──────────────────────────────────────
    socket.on('typing', ({ ticketId, isTyping }) => {
      if (!ticketId) return;
      socket.to(`ticket:${ticketId}`).emit('typing_indicator', {
        from: userName,
        role: isAdmin ? 'admin' : 'user',
        isTyping: Boolean(isTyping),
      });
    });

    // ── Mark read ─────────────────────────────────────────────
    socket.on('mark_read', (ticketId) => {
      if (!ticketId) return;
      db.markMessagesRead(ticketId, isAdmin ? 'admin' : 'user');
      if (isAdmin) broadcastStats(io, db);
    });

    // ── Join personal room (for notifications) ────────────────
    socket.join(`user:${uId}`);
    if (isAdmin) {
      socket.join('admins');
      // Send current stats to new admin connection
      const stats = db.getSupportStats();
      socket.emit('support_stats', stats);
    }

    // ── Disconnect ────────────────────────────────────────────
    socket.on('disconnect', () => {
      trackOnline(uId, socket.id, false);
      broadcastOnlineStatus(io);
    });
  });
}

function broadcastStats(io, db) {
  try {
    const stats = db.getSupportStats();
    io.to('admins').emit('support_stats', stats);
  } catch {}
}

function broadcastOnlineStatus(io) {
  const onlineList = Array.from(onlineUsers.keys());
  io.to('admins').emit('online_users', onlineList);
}

// Helper: are any admins currently connected?
export function isAdminOnline() {
  // We can check via io rooms but simpler to track separately if needed
  return true; // simplified
}
