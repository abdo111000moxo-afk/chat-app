const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

// قاعدة بيانات مؤقتة في الذاكرة
const users = new Map(); // socketId -> User Profile
const usersByCode = new Map(); // userCode -> socketId
const rooms = new Map(); // roomId -> Room Details

io.on('connection', (socket) => {
  // 1. تسجيل المستخدم
  socket.on('register_user', (userData) => {
    const user = {
      id: socket.id,
      name: userData.name,
      code: userData.code,
      avatar: userData.avatar || 'https://api.dicebear.com/7.x/bottts/svg?seed=' + userData.code,
      status: 'online'
    };
    users.set(socket.id, user);
    usersByCode.set(userData.code, socket.id);
    socket.emit('registered', user);
    io.emit('users_list_update', Array.from(users.values()));
  });

  // 2. إنشاء غرفة / الانضمام لها برابط
  socket.on('join_room', ({ roomId, roomName, isOwner }) => {
    socket.join(roomId);
    if (!rooms.has(roomId)) {
      rooms.set(roomId, {
        id: roomId,
        name: roomName || 'غرفة جديدة',
        ownerId: socket.id,
        muted: false
      });
    }
    const currentRoom = rooms.get(roomId);
    socket.emit('room_joined', currentRoom);
    io.to(roomId).emit('room_info', currentRoom);
  });

  // التحكم بصلاحيات الشات في الغرفة
  socket.on('toggle_room_chat', ({ roomId, muted }) => {
    const room = rooms.get(roomId);
    if (room && room.ownerId === socket.id) {
      room.muted = muted;
      io.to(roomId).emit('room_chat_status', { roomId, muted });
    }
  });

  // 3. إرسال الرسائل (خاص أو داخل غرفة)
  socket.on('send_message', (data) => {
    const sender = users.get(socket.id);
    if (!sender) return;

    const messagePayload = {
      id: 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      senderId: socket.id,
      senderName: sender.name,
      senderCode: sender.code,
      senderAvatar: sender.avatar,
      text: data.text,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      targetType: data.targetType, // 'direct' أو 'room'
      targetId: data.targetId,
      status: 'sent' // sent -> delivered -> read
    };

    if (data.targetType === 'room') {
      const room = rooms.get(data.targetId);
      if (room && room.muted && room.ownerId !== socket.id) {
        socket.emit('error_alert', 'الكتابة معطلة حالياً في هذه الغرفة بواسطة المشرف.');
        return;
      }
      io.to(data.targetId).emit('receive_message', messagePayload);
    } else {
      const recipientSocketId = usersByCode.get(data.targetId);
      socket.emit('receive_message', messagePayload); // للمرسل
      if (recipientSocketId) {
        messagePayload.status = 'delivered';
        io.to(recipientSocketId).emit('receive_message', messagePayload);
        socket.emit('message_status_update', { messageId: messagePayload.id, status: 'delivered' });
      }
    }
  });

  // تحديث حالة القراءة
  socket.on('mark_as_read', ({ messageId, senderCode }) => {
    const senderSocketId = usersByCode.get(senderCode);
    if (senderSocketId) {
      io.to(senderSocketId).emit('message_status_update', { messageId, status: 'read' });
    }
  });

  // 4. الاتصال المباشر (WebRTC Signaling)
  socket.on('call_user', ({ targetCode, signalData, ringtone }) => {
    const recipientSocketId = usersByCode.get(targetCode);
    const caller = users.get(socket.id);
    if (recipientSocketId && caller) {
      io.to(recipientSocketId).emit('incoming_call', {
        callerId: socket.id,
        callerCode: caller.code,
        callerName: caller.name,
        callerAvatar: caller.avatar,
        signalData,
        ringtone
      });
    } else {
      socket.emit('error_alert', 'المستخدم غير متصل حالياً');
    }
  });

  socket.on('answer_call', ({ to, signalData }) => {
    io.to(to).emit('call_accepted', { signalData });
  });

  socket.on('end_call', ({ to }) => {
    const target = usersByCode.get(to) || to;
    if (target) io.to(target).emit('call_ended');
  });

  // انقطاع الاتصال
  socket.on('disconnect', () => {
    const user = users.get(socket.id);
    if (user) {
      usersByCode.delete(user.code);
      users.delete(socket.id);
      io.emit('users_list_update', Array.from(users.values()));
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});