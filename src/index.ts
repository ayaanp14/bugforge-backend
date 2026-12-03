import "dotenv/config";
import express from "express";
import cors from "cors";
import compression from "compression";
import cookieParser from "cookie-parser";
import { createServer } from "http";
import { Server } from "socket.io";
import type { DefaultEventsMap } from "socket.io";
import authRouter from "./routes/auth.js";
import oauthRouter from "./routes/oauth.js";
import interviewsVoiceRouter from "./routes/interviews-voice.js";
import billingRouter from "./routes/billing.js";
import campusRouter from "./routes/campus.js";
import meRouter from "./routes/me.js";
import accountRouter from "./routes/account.js";
import applicationsRouter from "./routes/applications.js";
import skillsRouter from "./routes/skills.js";
import missionRouter from "./routes/mission.js";
import analysisRouter from "./routes/analysis.js";
import tutorRouter from "./routes/tutor.js";
import readinessRouter from "./routes/readiness.js";
import simulationsRouter from "./routes/simulations.js";
import companiesRouter from "./routes/companies.js";
import cohortsRouter from "./routes/cohorts.js";
import { recoverSubmissionAnalyses } from "./services/submission-analysis.js";
import { startSemanticIndex } from "./services/semantic-index.js";
import { checkCppPch, judgeVersion } from "./lib/judge-engine.js";
import { recoverBugCoach } from "./services/bug-coach.js";
import pushRouter from "./routes/push.js";
import usersRouter from "./routes/users.js";
import problemsRouter, { forgetProblemNumbers } from "./routes/problems.js";
import { assignProblemNumbers } from "./lib/problem-numbers.js";
import executionRouter from "./routes/execution.js";
import leaderboardRouter from "./routes/leaderboard.js";
import bugChallengesRouter from "./routes/bug-challenges.js";
import pairRoomsRouter, { afterRoomClosed } from "./routes/pair-rooms.js";
import interviewsRouter from "./routes/interviews.js";
import communityRouter from "./routes/community.js";
import duelsRouter from "./routes/duels.js";
import feedbackRouter from "./routes/feedback.js";
import aptitudeRouter from "./routes/aptitude.js";
import mockTestsRouter from "./routes/mock-tests.js";
import skillTestsRouter from "./routes/skill-tests.js";
import contestsRouter from "./routes/contests.js";
import roadmapRouter from "./routes/roadmap.js";
import seoRouter from "./routes/seo.js";
import studyPlansRouter from "./routes/study-plans.js";
import assistantRouter from "./routes/assistant.js";
import resumesRouter from "./routes/resumes.js";
import compilerRouter from "./routes/compiler.js";
import visitorPassRouter from "./routes/visitor-pass.js";
import proofRouter from "./routes/proof.js";
import battlesRouter from "./routes/battles.js";
import { sqlRouter } from "./routes/sql.js";
import { notesRouter } from "./routes/notes.js";
import designPracticeRouter from "./routes/design-practice.js";
import virtualContestsRouter from "./routes/virtual-contests.js";
import { ALLOWED_ORIGINS, CAMPAIGN_URL } from "./lib/sites.js";
import shareCardsRouter, { shareImage } from "./routes/share-cards.js";
import { recoverAnalyses } from "./services/resumes.js";
import { checkRoadmapSeeded } from "./services/roadmap.js";
import { checkStudyPlansSeeded } from "./services/study-plans.js";
import eventsRouter from "./routes/events.js";
import adminRouter from "./routes/admin.js";
import { adminHonoursRouter, honoursRouter } from "./routes/honours.js";
import { framesRouter } from "./routes/frames.js";
import wrappedRouter from "./routes/wrapped.js";
import { goodiesRouter } from "./routes/goodies.js";
import referralsRouter from "./routes/referrals.js";
import { videoStudioRouter } from "./routes/video-studio.js";
import { registerVideoJobs } from "./services/video-studio.js";
import { registerCrosspostJobs } from "./services/crosspost.js";
import { registerSearchPingJobs } from "./services/search-pings.js";
import { todayContest } from "./services/daily-contest.js";
import { optionalAuth } from "./middleware/auth.js";
import { addKickedUser, kickedUserIdsOf } from "./lib/room-kicks.js";
import { platformGuard } from "./middleware/platformGuard.js";
import { displayNameOf } from "./lib/display-name.js";
import { readEmail, readUsername } from "./lib/identity.js";
import { securityHeaders } from "./middleware/security-headers.js";
import { authLimiter, emailCheckLimiter, generalLimiter, loginAccountLimiter, otpRequestLimiter, registerLimiter } from "./middleware/rate-limit.js";
import { prisma } from "./lib/prisma.js";
import { ROBOTS_TXT } from "./lib/robots.js";
import { setIo, setRoomEvictor, duelRoom, USER_NAMESPACE, userRoom } from "./lib/realtime.js";
import { markActiveDuelsAbsent, setDuelPresence } from "./lib/duels.js";
import { watchMatches } from "./services/match-watch.js";
import { warmRedis, closeRedis } from "./lib/redis.js";
import { startCacheInvalidationListener } from "./lib/cache.js";
import { encodeCode } from "./lib/obfuscation.js";
import { generateRecoveryCode } from "./lib/room-codes.js";
import { readSessionToken, cookieFromHeader, SESSION_COOKIE } from "./lib/auth-session.js";
import { isSessionRevoked, revokedSessionsSweep } from "./lib/session-revocation.js";
import { describeError, errorTelemetry, noteRequestError, reportError } from "./lib/telemetry.js";
import { registerJob, startScheduler } from "./lib/scheduler.js";
import { registerReminderJobs } from "./services/reminders.js";
import { tournamentRemindersJob } from "./services/tournament-reminders.js";
import { contestPayoutJob } from "./services/daily-contest-rewards.js";
import { pushUnreadCount } from "./services/notifications.js";

const app = express();
const httpServer = createServer(app);
const PORT = Number(process.env["PORT"] ?? 3001);

/**
 * Railway's proxy reuses idle upstream connections. Node closes an idle
 * keep-alive socket after 5s by default, so a request the proxy sent down a
 * connection Node had just decided to drop surfaced to the user as a random
 * 502. Outliving the proxy's own idle window (60s) means Node is never the
 * side that hangs up first; headersTimeout has to exceed keepAliveTimeout or
 * Node refuses the pairing.
 */
httpServer.keepAliveTimeout = 65_000;
httpServer.headersTimeout = 66_000;

// Not a defence, but there is no reason to tell a scanner which framework
// and version to look up. Disabled once here rather than stripped per response.
app.disable("x-powered-by");

/** Per-socket chatter (connect, join, identify) only when asked for. */
const SOCKET_DEBUG = process.env["SOCKET_DEBUG_LOGS"] === "true";
const socketDebug = (...args: unknown[]): void => {
  if (SOCKET_DEBUG) console.log(...args);
};

/**
 * One proxy sits in front of this service in production. Saying so is what
 * makes `req.ip` the caller's address rather than the load balancer's, and
 * every rate limit is keyed on that: without it the whole internet shares one
 * bucket and a single attacker locks everyone out.
 *
 * It is deliberately the number 1 and not `true`. Trusting every hop would let
 * a caller prepend their own X-Forwarded-For and choose which address they are
 * limited as, which defeats the limiting entirely.
 */
app.set("trust proxy", 1);
/**
 * Every header the SPA (and the mobile app) puts on a request. Anything not
 * listed is refused at preflight, so keep this in step with
 * frontend/src/lib/client-api.ts and store/api/apiSlice.ts.
 */
// X-Visitor-Pass: a visitor's proof of a Turnstile challenge, sent to the
// online compiler and the free ATS check (lib/visitor-pass).
const ALLOWED_HEADERS = ["Content-Type", "Authorization", "X-App-Platform", "X-App-Signature", "X-App-Timestamp", "X-Visitor-Pass"];

// --- Socket.io Setup ---

/** What the handshake middleware learns about a socket. */
interface SocketData {
  /** The account behind a verified session token; absent on an anonymous socket. */
  userId?: string;
  /** That token's `iat`: a later sign-in elsewhere closes sockets older than its own (lib/realtime closeReplacedSockets). */
  sessionIat?: number;
}

/**
 * Which pages may open a socket at all.
 *
 * `cors` below governs the long-polling transport only: a browser applies
 * no CORS to a WebSocket upgrade, and engine.io checks nothing about the
 * origin unless told to. The handshake also accepts the `__session` cookie
 * (identifySocket), which the OAuth callbacks set on this host as
 * SameSite=None — so any page a signed-in person visited could open
 * `wss://api.codekairo.com` with their cookie attached and be seated as
 * them: joined to `user_<id>` with its kick notices, the host's recovery
 * codes and the call's WebRTC signalling (the partner's addresses). The REST
 * routes never had this hole; the guard's custom headers force a preflight.
 *
 * A browser always sends Origin on a WebSocket handshake, so a foreign one
 * is refused here, once per connection. No Origin means no browser — a
 * script — and nothing that can carry a victim's cookie. This host's own
 * origin is allowed too: React Native's Android WebSocket stamps the target
 * URL's origin when the app sets none (mobile/src/screens/pair), and this
 * host serves no page an attacker could run script from.
 */
const SELF_ORIGIN = (() => {
  try {
    return new URL(process.env["BACKEND_PUBLIC_URL"] ?? `http://localhost:${PORT}`).origin;
  } catch {
    return null;
  }
})();
const SOCKET_ORIGINS = new Set([...ALLOWED_ORIGINS, ...(SELF_ORIGIN ? [SELF_ORIGIN] : [])]);

const io = new Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>(httpServer, {
  cors: {
    origin: ALLOWED_ORIGINS,
    methods: ["GET", "POST"],
    allowedHeaders: ALLOWED_HEADERS,
    credentials: true
  },
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    callback(null, !origin || SOCKET_ORIGINS.has(origin));
  },
});

// Routes push duel updates through this handle rather than importing the server
setIo(io);
setRoomEvictor(unseatFromRoom);

/**
 * Who is on the other end of a socket.
 *
 * The SPA sends its session JWT as `auth.token` on the handshake; older
 * clients send nothing there, but the `__session` cookie rides along on a
 * credentialed connection, so that is checked too. Whatever is found is
 * verified the same way as an HTTP Bearer token, revocation included.
 *
 * An anonymous socket is still let through: the clients are being moved to
 * `auth.token` in parallel and this must not cut them off meanwhile. What
 * changes is that a verified identity, when present, overrides anything the
 * client later claims about itself, and the one privileged action (kicking)
 * requires it.
 */
async function identifySocket(socket: {
  handshake: { auth?: Record<string, unknown> | undefined; headers: { cookie?: string | undefined } };
  data: SocketData;
}): Promise<void> {
  try {
    const fromAuth: unknown = socket.handshake.auth?.["token"];
    const token =
      (typeof fromAuth === "string" && fromAuth) ||
      cookieFromHeader(socket.handshake.headers.cookie, SESSION_COOKIE);
    const claims = token ? readSessionToken(token) : null;
    if (claims && !(await isSessionRevoked(claims.userId, claims.iat, claims.jti))) {
      socket.data.userId = claims.userId;
      socket.data.sessionIat = claims.iat;
    }
  } catch (err) {
    console.error("Socket handshake auth error:", err);
  }
}

io.use(async (socket, next) => {
  await identifySocket(socket);
  next();
});

/**
 * The account channel: what the server pushes to a person rather than to a
 * room they joined. Today that is the notifications bell, which used to learn
 * about a new row only when the tab was focused and re-asked /api/me.
 *
 * Anonymous is refused here, unlike on `/`. A middleware error leaves
 * `socket.active` false on the client, so a visitor's socket fails once and
 * stops instead of retrying forever behind a backoff.
 */
const userNs = io.of(USER_NAMESPACE);

userNs.use(async (socket, next) => {
  await identifySocket(socket);
  if (!socket.data.userId) {
    next(new Error("unauthorized"));
    return;
  }
  next();
});

userNs.on("connection", (socket) => {
  const userId = socket.data.userId;
  if (!userId) {
    socket.disconnect(true);
    return;
  }
  socket.join(userRoom(userId));
  // The snapshot the page load used to get from /api/me, and the catch-up
  // after every reconnect: the badge is correct the moment the channel opens,
  // so nothing on the client has to ask over HTTP for what it missed.
  void pushUnreadCount(userId);
  socketDebug(`🔔 Account channel open: ${socket.id} (user ${userId})`);
});

// Tracks socket.id -> { roomId, userId, isHost, slug } for room dissolution
// `name`/`avatar` are the participant's own, read at the seat: a chat line
// is labelled with them, never with what the client says its name is.
const socketMetadata = new Map<string, { roomId: string, userId: string, isHost: boolean, slug: string, name: string, avatar: string | null }>();

/**
 * Takes an account's sockets out of a room: off the channel, off the seat
 * that admits their relays, off the call. The host's kick uses it, and a
 * cohort owner removing a member does too (lib/realtime evictFromRoom).
 * Declared here, used once the server exists — the function only runs later.
 */
async function unseatFromRoom(roomId: string, userId: string): Promise<void> {
  const sockets = await io.in(`user_${userId}`).fetchSockets();
  for (const s of sockets) {
    s.leave(roomId);
    const seat = socketMetadata.get(s.id);
    if (seat && seat.roomId === roomId) socketMetadata.delete(s.id);
  }
  dropAudioParticipant(roomId, userId);
}

// Room cleanup timers to avoid closing on brief refresh
const roomCleanupTimers = new Map<string, NodeJS.Timeout>();

/**
 * How long an empty room waits before it closes. It covers a refresh (two
 * seconds) and, since it is the only thing between a solo host and "the
 * host has ended the session", a dropped connection too: a Wi-Fi roam or a
 * phone switching to mobile data takes twenty to forty seconds to come
 * back, and at twenty the host returned to a closed room and a lobby. The
 * socket client's own reconnect backoff tops out at five seconds, so a
 * minute after the network is back the seat is retaken.
 */
const ROOM_EMPTY_GRACE_MS = 60_000;

/** Host-gone timers, by room: after the grace period the seat passes on. */
const hostReassignTimers = new Map<string, NodeJS.Timeout>();

/** Sockets seated in a room for one account. */
function seatsOf(roomId: string, userId: string): number {
  let n = 0;
  for (const meta of socketMetadata.values()) if (meta.roomId === roomId && meta.userId === userId) n += 1;
  return n;
}

/**
 * The host's sockets have all gone. Give them the same grace a refresh gets,
 * then hand the room to whoever has been seated longest — a guest used to be
 * left in a headless room with no kick, no close and no recovery code, and
 * the host's absence was not even announced.
 */
function scheduleHostReassign(roomId: string, hostId: string) {
  const pending = hostReassignTimers.get(roomId);
  if (pending) clearTimeout(pending);
  hostReassignTimers.set(
    roomId,
    setTimeout(async () => {
      hostReassignTimers.delete(roomId);
      try {
        if (seatsOf(roomId, hostId) > 0) return;
        const room = await prisma.pairRoom.findUnique({
          where: { id: roomId },
          include: { participants: { include: { user: { select: { name: true, username: true, avatar_url: true } } }, orderBy: { joinedAt: "asc" } } },
        });
        if (!room || room.status === "closed") return;
        if (room.participants.find((p) => p.role === "host")?.userId !== hostId) return;
        // The longest-seated participant who is actually here.
        const heir = room.participants.find((p) => p.userId !== hostId && seatsOf(roomId, p.userId) > 0);
        if (!heir) return;

        await prisma.$transaction([
          prisma.roomParticipant.updateMany({ where: { roomId, userId: hostId }, data: { role: "guest" } }),
          prisma.roomParticipant.updateMany({ where: { roomId, userId: heir.userId }, data: { role: "host" } }),
          // The REST reads and the submit credit follow `createdBy`.
          prisma.pairRoom.update({ where: { id: roomId }, data: { createdBy: heir.userId } }),
        ]);
        for (const [, meta] of socketMetadata) {
          if (meta.roomId !== roomId) continue;
          meta.isHost = meta.userId === heir.userId;
        }
        io.to(roomId).emit(
          "participant-update",
          room.participants.map((p) => ({
            userId: p.userId,
            name: displayNameOf(p.user),
            avatar_url: p.user.avatar_url,
            role: p.userId === heir.userId ? "host" : "guest",
          })),
        );
        io.to(roomId).emit("host-changed", { userId: heir.userId, name: displayNameOf(heir.user) });
      } catch (err) {
        console.error("host reassignment error:", err);
      }
    }, 20000),
  );
}

async function softDeleteRoom(roomId: string, slug: string) {
  // The in-memory state goes first, whatever the database says. A room whose
  // row was already deleted (DELETE /api/pair-rooms/:id) made the update
  // throw, and its code buffer — up to 200 KB — stayed in the map for the
  // life of the process; the audio roster and the handover timer with it.
  roomLatestCode.delete(roomId);
  roomAudioParticipants.delete(roomId);
  const handover = hostReassignTimers.get(roomId);
  if (handover) {
    clearTimeout(handover);
    hostReassignTimers.delete(roomId);
  }
  try {
    socketDebug(`🧹 Soft-deleting room ${roomId} (status -> closed)`);
    // updateMany: a row that is gone, or already closed, is a no-op rather
    // than an error, and a closed room keeps its original endedAt.
    const { count } = await prisma.pairRoom.updateMany({
      where: { id: roomId, status: { not: "closed" } },
      data: { status: "closed", endedAt: new Date() },
    });
    io.to(roomId).emit("room-ended", { slug });
    // Only when this call closed it: the lobby and the participants'
    // pairing history (routes/pair-rooms afterRoomClosed).
    if (count > 0) await afterRoomClosed(roomId);
  } catch (err) {
    console.error("Soft delete room error:", err);
  }
}

async function handleParticipantLeave(roomId: string, userId: string, slug: string) {
  try {
    // Note: We don't delete participants for history, but we need to track active ones.
    // For now, we rely on checking if any sockets are still in the room channel.
    const socketsInRoom = await io.in(roomId).fetchSockets();
    if (socketsInRoom.length === 0) {
      // Last person left, start cleanup timer
      if (roomCleanupTimers.has(roomId)) clearTimeout(roomCleanupTimers.get(roomId)!);

      const timer = setTimeout(async () => {
        roomCleanupTimers.delete(roomId);
        // The grace period exists so a refresh does not close the room, so
        // the room must be checked again when it ends: the timer was armed
        // when the last socket left, and nothing cancelled it when that
        // socket came back. A solo host who pressed F5 was back in two
        // seconds and still got "the host has ended the session" at twenty.
        try {
          const stillThere = await io.in(roomId).fetchSockets();
          if (stillThere.length > 0) return;
        } catch (err) {
          console.error("room grace re-check error:", err);
        }
        softDeleteRoom(roomId, slug);
      }, ROOM_EMPTY_GRACE_MS);

      roomCleanupTimers.set(roomId, timer);
    }
  } catch (err) {
    console.error("handleParticipantLeave error:", err);
  }
}

// Latest editor code per active room — a late joiner receives the current
// buffer immediately instead of waiting for the next keystroke.
const roomLatestCode = new Map<string, string>();

/**
 * Who is on the voice call in each room.
 *
 * Module scope, like the code buffer above. This used to be created inside the
 * connection handler, which made it per-socket: each participant kept a private
 * list of who they had heard join, nobody's list agreed, and it vanished with
 * the socket. Cleared when the room closes and pruned as people drop.
 */
const roomAudioParticipants = new Map<string, Set<string>>();

/** Take someone off a room's call and tell the room, if they were on it. */
function dropAudioParticipant(roomId: string, userId: string): void {
  const call = roomAudioParticipants.get(roomId);
  if (!call?.delete(userId)) return;
  if (call.size === 0) roomAudioParticipants.delete(roomId);
  io.to(roomId).emit("user-left-audio", { userId });
  io.to(roomId).emit("audio-participants-update", Array.from(call));
}

io.on("connection", (socket) => {
  socketDebug(`🔌 New client connected: ${socket.id}${socket.data.userId ? ` (user ${socket.data.userId})` : ""}`);

  // A verified socket is addressable by account from the start, whether or
  // not the client remembers to identify itself.
  if (socket.data.userId) socket.join(`user_${socket.data.userId}`);

  // ── Duels: one room per duel, so /api/duels can push straight to both sides
  //
  // Seated players only. The room carries the live scoreboard and the
  // "opponent is submitting" nudges; any socket used to be able to subscribe
  // to any duel by id and watch a stranger's fight tick by.
  //
  // Being in the room is also the player's presence: a duel has no clock, so
  // an opponent who is gone is what lets the side that stayed claim it
  // (lib/duels setDuelPresence, POST /api/duels/:id/claim). A player is gone
  // when their *last* socket leaves — a second tab closing is not leaving.
  const duelsJoined = new Set<string>();
  const stillHere = (duelId: string, userId: string) => {
    const room = io.sockets.adapter.rooms.get(duelRoom(duelId));
    if (!room) return false;
    for (const sid of room) if (sid !== socket.id && io.sockets.sockets.get(sid)?.data.userId === userId) return true;
    return false;
  };
  const leftDuel = (duelId: string) => {
    const userId = socket.data.userId;
    duelsJoined.delete(duelId);
    if (!userId || stillHere(duelId, userId)) return;
    setDuelPresence(duelId, userId, false).catch((err) => console.error("duel presence error:", err));
  };
  // `ack`, when passed, answers once the socket is in the room: the client
  // fetches its catch-up copy of the duel then, so nothing pushed between
  // that read and the join can fall in the gap (hooks/useDuelSocket).
  socket.on("join-duel", async (duelId: string, ack?: (res: { ok: boolean }) => void) => {
    const reply = (ok: boolean) => {
      if (typeof ack === "function") ack({ ok });
    };
    if (typeof duelId !== "string" || !duelId) return reply(false);
    const userId = socket.data.userId;
    if (!userId) return reply(false);
    try {
      const seat = await prisma.duelParticipant.findFirst({ where: { duelId, userId }, select: { id: true } });
      if (!seat) return reply(false);
      socket.join(duelRoom(duelId));
      duelsJoined.add(duelId);
      reply(true);
      await setDuelPresence(duelId, userId, true);
    } catch (err) {
      console.error("join-duel error:", err);
      reply(false);
    }
  });
  socket.on("leave-duel", (duelId: string) => {
    if (typeof duelId !== "string" || !duelId) return;
    socket.leave(duelRoom(duelId));
    if (duelsJoined.has(duelId)) leftDuel(duelId);
  });

  // ── Battles knockout matches: the players' code, relayed live to the
  // organizers watching (services/match-watch-rules.ts has the protocol).
  watchMatches(io, socket);

  /**
   * The room this socket has been admitted to, if it is the one named.
   *
   * Every room event used to relay to whatever `roomId` the payload named:
   * a socket that had never joined — a stranger with a room id off the
   * lobby, a kicked participant coming back over the socket alone — could
   * read the live buffer, overwrite it, and flip the partner's Run spinner.
   * Admission is decided once, in `join-room`, against the participant
   * table, and everything after that checks it here.
   */
  const admittedTo = (roomId: unknown) => {
    const meta = socketMetadata.get(socket.id);
    return meta && typeof roomId === "string" && meta.roomId === roomId ? meta : null;
  };

  /**
   * `ack`, when the client passes one, answers with the seat and the room's
   * current buffer instead of pushing the buffer as a `code-update`. A client
   * coming back from a dropped connection has edits the server never saw
   * (socket.io flushes what it buffered while offline *before* this handler
   * re-seats the new socket, so those were refused as unadmitted) — pushed
   * blindly, the stale buffer replaced them in the editor. With the ack the
   * client compares and decides; a client that sends no ack (older builds)
   * gets the push as before.
   */
  socket.on("join-room", async (roomId: string, ack?: unknown) => {
    const reply = typeof ack === "function" ? (ack as (r: { ok: boolean; reason?: string; code?: string | null }) => void) : null;
    // Only a verified socket can be seated: the identity is the participant
    // row, and a claim from the client is not one.
    const userId = socket.data.userId;
    if (!userId || typeof roomId !== "string" || !roomId) {
      socket.emit("join-denied", { reason: "unauthenticated" });
      reply?.({ ok: false, reason: "unauthenticated" });
      return;
    }

    try {
      const room = await prisma.pairRoom.findUnique({
        where: { id: roomId },
        include: {
          problem: { select: { slug: true } },
          participants: {
            include: { user: { select: { id: true, name: true, username: true, avatar_url: true } } }
          }
        }
      });

      const participant = room?.participants.find((p: any) => p.userId === userId);
      if (!room || !participant || room.status === "closed") {
        const reason = !room ? "not_found" : room.status === "closed" ? "closed" : "not_participant";
        socket.emit("join-denied", { reason });
        reply?.({ ok: false, reason });
        return;
      }

      // Seated. A socket that was in another room moves out of it first.
      const previous = socketMetadata.get(socket.id);
      if (previous && previous.roomId !== roomId) socket.leave(previous.roomId);
      socket.join(roomId);
      socketMetadata.set(socket.id, {
        roomId,
        userId,
        isHost: participant.role === "host",
        slug: room.problem.slug,
        name: participant.user?.name || participant.user?.username || "Anonymous",
        avatar: participant.user?.avatar_url ?? null,
      });

      // Somebody is here: the close-on-empty timer, if one was armed by the
      // socket this replaces, is off — and so is the host handover if this
      // is the host coming back.
      const pending = roomCleanupTimers.get(roomId);
      if (pending) {
        clearTimeout(pending);
        roomCleanupTimers.delete(roomId);
      }
      if (participant.role === "host") {
        const handover = hostReassignTimers.get(roomId);
        if (handover) {
          clearTimeout(handover);
          hostReassignTimers.delete(roomId);
        }
      }

      // The room's current code goes straight to the joining socket: through
      // the ack where the client asked for one, as a push otherwise.
      const latestCode = roomLatestCode.get(roomId);
      if (reply) reply({ ok: true, code: latestCode ?? null });
      else if (latestCode) socket.emit("code-update", latestCode);
      socketDebug(`👤 Client ${socket.id} (User: ${userId}) joined room: ${roomId}`);

      const participants = room.participants.map((p: any) => ({
        userId: p.userId,
        name: displayNameOf(p.user),
        avatar_url: p.user.avatar_url,
        role: p.role
      }));
      io.to(roomId).emit("participant-update", participants);
    } catch (err) {
      console.error("Socket join-room error:", err);
      // A client waiting on the ack must hear something, or it sits on a
      // socket that is connected but not seated.
      reply?.({ ok: false, reason: "error" });
    }
  });

  socket.on("identify-user", (claimedUserId: string) => {
    // The account room was joined on connect from the verified token. A claim
    // from the client is never honoured: `user_<id>` carries that account's
    // private events (a kick, the audio call's signalling), and an anonymous
    // socket could name anyone and receive them.
    const verified = socket.data.userId;
    if (typeof claimedUserId === "string" && claimedUserId && claimedUserId !== verified) {
      socketDebug(`🆔 Socket ${socket.id} claimed user ${claimedUserId} (verified: ${verified ?? "none"}); ignoring`);
    }
  });

  socket.on("user-joined-notify", ({ roomId, name }: { roomId: string, name: string }) => {
    if (!admittedTo(roomId)) return;
    socket.to(roomId).emit("user-joined", { name: typeof name === "string" ? name.slice(0, 80) : "Someone" });
  });

  socket.on("code-update", ({ roomId, code }: { roomId: string, code: string }) => {
    if (!admittedTo(roomId) || typeof code !== "string") return;
    // The buffer is bounded: it is held for every live room and a client can
    // send anything up to the socket's own frame limit.
    if (code.length > 200_000) return;
    roomLatestCode.set(roomId, code);
    socket.to(roomId).emit("code-update", code);
  });

  socket.on("cursor-update", ({ roomId, cursor }: { roomId: string, userId: string, cursor: any }) => {
    // Identity comes from the seat, not the payload.
    const meta = admittedTo(roomId);
    if (!meta) return;
    socket.to(roomId).emit("cursor-update", { userId: meta.userId, cursor });
  });

  socket.on("chat-message", ({ roomId, message }: { roomId: string, message: any }) => {
    const meta = admittedTo(roomId);
    if (!meta || !message || typeof message !== "object") return;
    const text = typeof message.text === "string" ? message.text.slice(0, 2000) : "";
    if (!text.trim()) return;
    // Everything but the text is stamped server-side. The name and avatar
    // used to travel from the client, so a participant could post as the
    // host (or as "You" on the host's screen) with a tracking-pixel avatar,
    // and a line with no `sender` broke every peer's chat (security audit
    // 2026-10-30). Only the display timestamp is still the sender's string.
    const timestamp = typeof message.timestamp === "string" ? message.timestamp.slice(0, 16) : "";
    io.to(roomId).emit("chat-message", {
      text,
      timestamp,
      sender: meta.name,
      ...(meta.avatar ? { senderAvatar: meta.avatar } : {}),
      senderId: meta.userId,
    });
  });

  socket.on("typing", ({ roomId, name, isTyping }: { roomId: string, userId: string, name: string, isTyping: boolean }) => {
    const meta = admittedTo(roomId);
    if (!meta) return;
    socket.to(roomId).emit("partner-typing", { userId: meta.userId, name, isTyping: Boolean(isTyping) });
  });

  socket.on("remote-run-start", ({ roomId }: { roomId: string }) => {
    if (!admittedTo(roomId)) return;
    socket.to(roomId).emit("remote-run-start");
  });

  // The whole payload is forwarded: the client sends `timingInsights`
  // alongside `results` and the partner reads both, but only `results`
  // used to make it across.
  socket.on("remote-run-results", ({ roomId, ...payload }: { roomId: string, results: any, timingInsights?: any, error?: string }) => {
    if (!admittedTo(roomId)) return;
    socket.to(roomId).emit("remote-run-results", payload);
  });

  socket.on("remote-submit-start", ({ roomId }: { roomId: string }) => {
    if (!admittedTo(roomId)) return;
    socket.to(roomId).emit("remote-submit-start");
  });

  // The client nests the verdict under `results` and the partner reads it
  // flat (`data.verdict`), as it always has; `timingInsights` and `error`
  // ride alongside.
  socket.on("remote-submit-results", ({ roomId, results, timingInsights, error }: { roomId: string, results?: any, timingInsights?: any, error?: string }) => {
    if (!admittedTo(roomId)) return;
    socket.to(roomId).emit("remote-submit-results", { ...(results && typeof results === "object" ? results : {}), timingInsights, error });
  });

  socket.on("kick-participant", async ({ roomId, targetUserId }: { roomId: string, targetUserId: string }) => {
    try {
      // 1. Only the room's host may kick, and only a verified socket can be
      //    the host: the claim a client makes about itself is not enough for
      //    an action that removes someone else.
      const requesterId = socket.data.userId;
      if (!requesterId) {
        socketDebug(`🚫 kick-participant from unverified socket ${socket.id} refused`);
        return;
      }
      if (typeof roomId !== "string" || typeof targetUserId !== "string" || !roomId || !targetUserId) return;

      const host = await prisma.roomParticipant.findFirst({
        where: { roomId, role: "host" },
        select: { userId: true },
      });
      if (!host || host.userId !== requesterId) {
        console.warn(`kick-participant: user ${requesterId} is not the host of room ${roomId}; refused`);
        return;
      }
      // The host cannot kick themselves out of their own room.
      if (targetUserId === requesterId) return;

      // 2. Remove participant from database & Add to Kicked List & Generate Recovery Hash
      await prisma.roomParticipant.deleteMany({
        where: { roomId, userId: targetUserId }
      });

      // A kicked participant must not be able to guess — or remember — their
      // way back in, so the recovery code is a fresh one on every kick. It
      // used to be re-encoded in place: `encodeCode(existing)` wrapped the
      // already-encoded value a second time, so from the second kick on the
      // host was reading out a base64 blob that could never match, and the
      // code never actually changed.
      const recoveryCode = generateRecoveryCode();
      // `kickedUserIds` is a Json column, not a scalar list, and Prisma's
      // `{ push }` is only an append on the latter — here it stored the
      // object itself and destroyed the array (see lib/room-kicks.ts). The
      // append is now one atomic statement; the new recovery code is an
      // ordinary column and rides along beside it.
      await Promise.all([
        addKickedUser(roomId, targetUserId),
        prisma.pairRoom.update({
          where: { id: roomId },
          data: { recoveryCode: encodeCode(recoveryCode) },
          select: { id: true },
        }),
      ]);

      // 3. Notify the target user specifically
      io.to(`user_${targetUserId}`).emit("kicked-from-room");

      // 4. Force their socket(s) to leave the room channel, and the call. The
      //    seat is revoked too, so the socket cannot keep relaying into the
      //    room it was just removed from.
      await unseatFromRoom(roomId, targetUserId);

      // 5. Update the room's participant list for everyone else
      const room = await prisma.pairRoom.findUnique({
        where: { id: roomId },
        include: {
          participants: {
            include: { user: { select: { name: true, username: true, avatar_url: true } } }
          }
        }
      });

      if (room) {
        const participants = room.participants.map((p: any) => ({
          userId: p.userId,
          name: displayNameOf(p.user),
          avatar_url: p.user.avatar_url,
          role: p.role
        }));
        io.to(roomId).emit("participant-update", participants);
        // The kicked list is everyone's business; the recovery code is the
        // host's alone (the REST read hides it from guests for the same
        // reason), so it goes to the host's account room, not the room.
        const kicked = kickedUserIdsOf(room.kickedUserIds);
        io.to(roomId).emit("kicked-update", { kickedUserIds: kicked, recoveryCode: null });
        io.to(`user_${requesterId}`).emit("kicked-update", {
          kickedUserIds: kicked,
          recoveryCode: room.recoveryCode
        });
      }
    } catch (err) {
      console.error("Socket kick-participant error:", err);
    }
  });

  socket.on("host-leaving", async ({ roomId }: { roomId: string }) => {
    // `isHost` was decided in join-room against the participant table for a
    // verified socket, so this cannot be reached by naming the host's id.
    const meta = admittedTo(roomId);
    if (meta && meta.isHost) {
      socketDebug(`📢 Host explicitly closing room: ${roomId}`);
      await softDeleteRoom(roomId, meta.slug);
    }
  });

  socket.on("leave-room", async ({ roomId }: { roomId: string, userId?: string }) => {
    const meta = admittedTo(roomId);
    if (meta) {
      socketDebug(`👤 User ${meta.userId} explicitly left room ${roomId}`);
      socket.leave(roomId);
      socketMetadata.delete(socket.id);
      dropAudioParticipant(roomId, meta.userId);
      if (meta.isHost && seatsOf(roomId, meta.userId) === 0) scheduleHostReassign(roomId, meta.userId);
      await handleParticipantLeave(roomId, meta.userId, meta.slug);
    }
  });

  // --- Audio Signaling ---
  //
  // Every event here is scoped to the seat: who is on the call, and whose
  // signalling a socket may relay, both come from `join-room`, never from
  // the payload. An anonymous socket could otherwise name any account and
  // receive — or answer — that account's WebRTC offers.

  socket.on("join-audio", ({ roomId }: { roomId: string, userId?: string }) => {
    const meta = admittedTo(roomId);
    if (!meta) return;
    let call = roomAudioParticipants.get(roomId);
    if (!call) {
      call = new Set();
      roomAudioParticipants.set(roomId, call);
    }
    call.add(meta.userId);

    socket.to(roomId).emit("user-joined-audio", { userId: meta.userId });
    io.to(roomId).emit("audio-participants-update", Array.from(call));
  });

  socket.on("audio-signal", ({ roomId, targetUserId, signal }: any) => {
    const meta = admittedTo(roomId);
    if (!meta || typeof targetUserId !== "string" || !targetUserId) return;
    // Only to somebody on this room's call.
    if (!roomAudioParticipants.get(roomId)?.has(targetUserId)) return;
    io.to(`user_${targetUserId}`).emit("audio-signal", { signal, fromUserId: meta.userId });
  });

  socket.on("leave-audio", ({ roomId }: { roomId: string, userId?: string }) => {
    const meta = admittedTo(roomId);
    if (!meta) return;
    dropAudioParticipant(roomId, meta.userId);
  });

  socket.on("get-audio-participants", (roomId: string) => {
    if (!admittedTo(roomId)) return;
    socket.emit("audio-participants-update", Array.from(roomAudioParticipants.get(roomId) || []));
  });

  socket.on("disconnect", async () => {
    socketDebug(`🔌 Client disconnected: ${socket.id}`);
    for (const duelId of [...duelsJoined]) leftDuel(duelId);
    const meta = socketMetadata.get(socket.id);
    if (meta) {
      socketMetadata.delete(socket.id);
      // A dropped socket is off the call whether or not it said goodbye.
      dropAudioParticipant(meta.roomId, meta.userId);
      if (meta.isHost && seatsOf(meta.roomId, meta.userId) === 0) scheduleHostReassign(meta.roomId, meta.userId);
      // Check if room should be closed
      await handleParticipantLeave(meta.roomId, meta.userId, meta.slug);
    }
  });
});

/**
 * Hardening headers go on before anything else, so they are present on every
 * response including the ones the guard and the limiters reject.
 */
app.use(securityHeaders);

/**
 * Gzip/brotli for anything over a kilobyte. The catalogue payloads (problem
 * lists, aptitude pages, the dashboard) are JSON that shrinks five- to
 * ten-fold, and the SPA's host is a long way from Railway. Responses only —
 * the raw-body webhook below is a request body and is untouched by this.
 */
app.use(compression({ threshold: 1024 }));

/**
 * CORS goes ahead of the rate limiter so a preflight never spends a token:
 * `cors` answers OPTIONS itself, and a page that fires twenty requests would
 * otherwise count forty against the same address. `maxAge` lets the browser
 * keep the preflight answer for a day instead of asking before every call.
 */
// Ahead of the general CORS, which would answer this origin's preflight with
// nothing. No credentials: the campaign page sends its password as a header.
app.use("/api/video-studio", cors({ origin: CAMPAIGN_URL, methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"], allowedHeaders: ["Content-Type", "Authorization"], maxAge: 86400 }));
app.use(
  cors({
    origin: ALLOWED_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ALLOWED_HEADERS,
    maxAge: 86400,
  })
);

/** A ceiling for every caller, under which the per-route limits are stricter. */
// Ahead of the limiter: the edge Worker asks here for a public page's head
// and for the content sitemaps on a crawler's behalf (routes/seo.ts), and a
// crawl of thousands of URLs arrives from a handful of Cloudflare addresses
// — the per-address budget below would 429 it. The routes are unsigned,
// read-only, cached at the edge for an hour and here in-process; nothing
// they answer is more than the SPA shows a visitor.
app.use("/api/seo", seoRouter);
// A win picture, for the link-preview crawlers (routes/share-cards.ts):
// unsigned like the heads above, and ahead of the limiter for the same
// reason — LinkedIn, WhatsApp and X fetch from a few addresses each.
app.get("/api/share-cards/:id/image.jpg", shareImage);

app.use(generalLimiter);

/**
 * The payment webhook is signed over the exact bytes Cashfree sent, so it must
 * reach the route as a Buffer — `express.json()` would parse it, and the
 * re-serialised body would never reproduce the signature. Mounted before the
 * JSON parser so this one path wins; every other route is unaffected.
 */
app.use("/api/billing/webhook", express.raw({ type: "*/*", limit: "1mb" }));

// Strict Platform Guard
app.use(platformGuard);

// Above the 100kb default: a mock-test autosave carries every answer and code
// buffer of a sitting, and a bug-hunt submit carries a whole project's files.
//
// JSON only. No client sends a form-encoded body, and accepting one was a
// small hole: /api/auth/* is exempt from the platform guard, so a cross-site
// HTML form — which can only send form encoding — could post to those routes
// with the victim's `__session` cookie attached. Without the parser its body
// is nothing.
app.use(express.json({ limit: "512kb" }));

/**
 * Express 5 leaves `req.body` undefined when nothing was parsed (no body, no
 * content type, a non-JSON type). A dozen routes destructure it directly —
 * `const { code, language } = req.body` — and each answered 500 with a
 * TypeError, plus an ErrorReport row, to a request that was merely empty
 * (QA-002). One default here means every route reads `{}` and falls into
 * its own "… is required" validation. The webhook keeps its raw Buffer.
 */
app.use((req, _res, next) => {
  if (req.body === undefined) req.body = {};
  next();
});
app.use(cookieParser());

/**
 * Every 5xx this API answers becomes an ErrorReport row, with the error the
 * route logged attached (see lib/telemetry.ts). After the parsers so a body
 * that fails to parse is reported by the final handler below with its status,
 * not here as a bare 400.
 */
app.use(errorTelemetry);

/**
 * Guessing a credential is the attack these limits exist for, so they are
 * mounted ahead of the auth routes rather than inside them. Asking for a code
 * is limited harder still, because it also sends mail in our name. The login
 * form is limited twice: per address, and per account named, so a guess
 * spread across many addresses still runs into a ceiling.
 *
 * `/session-token` is excluded: the SPA calls it on every load to read the
 * token behind its own cookie, and it grants nothing to a caller who does not
 * already hold that cookie. `/handoff` and `/logout` are covered by the
 * general limiter alone — a handoff code is 256 random bits, not guessable,
 * and a sign-out grants nothing.
 */
app.use(
  [
    "/api/auth/login",
    "/api/auth/register",
    "/api/auth/verify-otp",
    "/api/auth/reset-password",
    "/api/auth/verify-email",
    "/api/me/password",
  ],
  authLimiter,
);
app.use("/api/auth/login", loginAccountLimiter);
app.use("/api/auth/register", registerLimiter);
app.use(["/api/auth/forgot-password", "/api/auth/resend-verification"], otpRequestLimiter);

// Routes
app.use("/api/auth", authRouter);
app.use("/api/auth", oauthRouter);
// Ahead of the /api/me routers so /api/me/skills/* is never offered to them first.
app.use("/api/me/skills", skillsRouter);
app.use("/api/me/mission", missionRouter);
app.use("/api/me/readiness", readinessRouter);
app.use("/api/me/submissions", analysisRouter);
// The application tracker (Phase 8, services/applications.ts).
app.use("/api/me/applications", applicationsRouter);
app.use("/api/me/honours", honoursRouter);
// Profile-picture frames: the picker and the one worn (routes/frames.ts).
app.use("/api/me/frames", framesRouter);
// CodeKairo Wrapped: the account's year as a story (routes/wrapped.ts).
app.use("/api/me/wrapped", wrappedRouter);
app.use("/api/me", meRouter);
// Privacy, export and deletion (routes/account.ts) — none of its paths is one of meRouter's.
app.use("/api/me", accountRouter);
app.use("/api/push", pushRouter);
app.use("/api/users", usersRouter);
// The tutor's /:slug/tutor paths first; the problems router has none of them.
app.use("/api/problems", tutorRouter);
app.use("/api/problems", problemsRouter);
app.use("/api/leaderboard", leaderboardRouter);
app.use("/api/bug-challenges", bugChallengesRouter);
app.use("/api/pair-rooms", pairRoomsRouter);
// Voice paths are namespaced under /session/:id/voice, so this shares the
// written router's prefix without shadowing any of its routes.
app.use("/api/interviews", interviewsVoiceRouter);
app.use("/api/interviews", interviewsRouter);
app.use("/api/billing", billingRouter);
app.use("/api/campus", campusRouter);
app.use("/api/community", communityRouter);
app.use("/api/duels", duelsRouter);
app.use("/api/feedback", feedbackRouter);
app.use("/api/aptitude", aptitudeRouter);
app.use("/api/tests", mockTestsRouter);
app.use("/api/skill-tests", skillTestsRouter);
app.use("/api/contests", contestsRouter);
app.use("/api/roadmap", roadmapRouter);
app.use("/api/study-plans", studyPlansRouter);
// SQL problems (routes/sql.ts, judged on lib/sql) and the CS notes (routes/notes.ts).
app.use("/api/sql", sqlRouter);
// Company simulations: a company's online assessment and interview rounds as one run (services/simulations.ts).
app.use("/api/simulations", simulationsRouter);
// The company directory (/companies): each company's coding questions, tests, process and experiences in one list.
app.use("/api/companies", companiesRouter);
// Study cohorts: a shared weekly goal and sessions on the pair rooms (Phase 9, services/cohorts.ts).
app.use("/api/cohorts", cohortsRouter);
app.use("/api/goodies", goodiesRouter);
// Invite links: /r/<code> on the site, credits on the friend's first solve (services/referrals).
app.use("/api/referrals", referralsRouter);
// The daily videos behind the Videos tab at campaign.codekairo.com (services/video-studio.ts).
app.use("/api/video-studio", videoStudioRouter);
app.use("/api/notes", notesRouter);
// The system design canvas and its reviews (services/design-practice.ts).
app.use("/api/design-practice", designPracticeRouter);
// Virtual contests and the CP rating (services/virtual-contests.ts).
app.use("/api/virtual-contests", virtualContestsRouter);
app.use("/api/assistant", assistantRouter);
// The upload route reads a raw file body with its own parser (see routes/resumes.ts).
app.use("/api/resumes", resumesRouter);
// The online compiler (/compiler/<language>), open to visitors behind a visitor pass.
app.use("/api/compiler", compilerRouter);
app.use("/api/visitor-pass", visitorPassRouter);
// The landing page's social proof: real counts, results and approved quotes (services/social-proof).
app.use("/api/proof", proofRouter);
// The tournament site, battles.codekairo.com (routes/battles.ts).
app.use("/api/battles", battlesRouter);
app.use("/api/share-cards", shareCardsRouter);
app.use("/api/events", eventsRouter);
app.use("/api/admin/honours", adminHonoursRouter);
app.use("/api/admin", adminRouter);
app.use("/api", executionRouter); 

// GET /api/username-check — the register form's live availability check.
// Reads the same rule registration applies (lib/identity.ts): the check used
// to allow any length and a mixed case the register route lower-cases, so
// the form lit up for a handle the server then refused (QA-026).
app.get("/api/username-check", optionalAuth, async (req: any, res) => {
  const raw = req.query.username;

  if (!raw || typeof raw !== "string") {
    res.status(400).json({ error: "Username is required." });
    return;
  }

  // 1. Format Validation
  const handle = readUsername(raw);
  if (!handle || typeof handle === "object") {
    res.json({ available: false, error: handle && typeof handle === "object" ? handle.error : "Invalid format" });
    return;
  }
  const username = handle;

  try {
    // 2. Uniqueness Check (Excluding self if logged in)
    const existingUser = await prisma.user.findFirst({
      where: {
        username: { equals: username },
        // If logged in, exclude self
        id: req.user?.userId ? { not: req.user.userId } : undefined
      },
      select: { id: true },
    });
 
    if (existingUser) {
      res.json({ available: false, error: "Taken" });
    } else {
      res.json({ available: true });
    }
  } catch (err) {
    console.error("GET /api/username-check error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});


// GET /api/email-check — the register form's live "already registered?" mark,
// the same answer /register gives on submit ("Email already registered."),
// shown while the address is typed instead of after the form is sent.
app.get("/api/email-check", emailCheckLimiter, async (req, res) => {
  const email = readEmail(req.query.email);
  if (!email) {
    res.json({ available: false, error: "Enter a valid email address." });
    return;
  }
  try {
    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
    res.json(existing ? { available: false, error: "Taken" } : { available: true });
  } catch (err) {
    console.error("GET /api/email-check error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});
 
// Health check
app.get("/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// Anything under /api that no router claimed. Without this Express's own
// finalhandler answered with an HTML "Cannot GET" page — and its own
// Content-Security-Policy — to clients that only ever read JSON (QA-028).
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// The API is not a website: a crawler that reaches this host (it is linked
// from the SPA's CSP, and an OAuth redirect or a shared link can land it
// here) has nothing to index, and every response says so with
// X-Robots-Tag: noindex, nofollow (middleware/security-headers).
//
// But /api/ must stay *crawlable*, which is not the same thing. This host
// was `Disallow: /` outright until 2026-09-22, and that is what a rendering
// crawler obeys when the SPA fetches its content: "Google Search won't
// render JavaScript from blocked files or on blocked pages" — Googlebot
// skips the request entirely rather than making it and discarding the
// answer. So every page whose words come from this API rendered its
// empty state for Google and was filed as a **soft 404**: a study lesson
// came out as "That lesson does not exist.", a problem as "Problem not
// found", a topic hub and an aptitude section likewise — and the article
// the Worker writes into the HTML could not save them, because the boot
// script hides it the moment the app takes over (lib/seo/prerender,
// `data-app`). Roughly 2,400 indexable URLs, every one of them content
// pages.
//
// Disallow and noindex answer different questions and do not substitute
// for each other: the disallow is what kept Google from ever reading the
// noindex. Allowing /api/ costs nothing — these reads are public
// (optionalAuth) and reachable with or without a robots rule, which is
// advisory — and the noindex header keeps the JSON itself out of the
// index, now that a crawler is allowed to fetch it and see it. The
// disallow stays for everything else on the host.
//
// Allow before Disallow for readability only; a crawler picks the most
// specific match, not the first. The rules live in lib/robots.ts so
// robots.test.ts can assert them — importing this file starts a server.
app.get("/robots.txt", (_req, res) => {
  res.type("text/plain").send(ROBOTS_TXT);
});

/**
 * The last word on any error no route handled.
 *
 * Express 5 forwards a rejected promise from any handler here automatically,
 * and its built-in handler answers 500 while printing nothing when NODE_ENV is
 * production. That is how `/voice/complete` could return 500 with no trace of
 * it in the Railway logs at all — the failure was real, the record of it was
 * not. Every unhandled error in the API had the same blind spot; this closes
 * it for all of them rather than for one route.
 *
 * The response body stays deliberately vague: the detail belongs in the log,
 * not in something a caller can read.
 */
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // The 5xx hook reads this back when the response finishes.
  noteRequestError(err);
  console.error(
    `[unhandled] ${req.method} ${req.originalUrl}:`,
    JSON.stringify({
      name: err?.name,
      // Prisma puts its P-codes here, which separates a database failure from
      // anything else at a glance.
      code: err?.code,
      message: err?.message ?? String(err),
      stack: String(err?.stack ?? "").split("\n").slice(0, 6).join(" | "),
    }),
  );
  if (res.headersSent) return;
  // The body parser's own refusals are the caller's problem, not ours, and
  // they carry a status: a paste bigger than the 512 kb limit, or a body
  // that is not JSON, used to come back as "Internal server error".
  const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 413) {
    res.status(413).json({ error: "That request is too large. Code and inputs are limited to 512 KB in total." });
    return;
  }
  if (status === 400 && err?.type === "entity.parse.failed") {
    res.status(400).json({ error: "The request body was not valid JSON." });
    return;
  }
  res.status(status).json({ error: status === 500 ? "Internal server error" : err?.message ?? "Bad request" });
});

/**
 * A rejection nobody awaited would otherwise take the process down silently
 * under Node's default, losing every in-flight interview with it.
 */
process.on("unhandledRejection", (reason: any) => {
  console.error("[unhandledRejection]", reason?.stack ?? reason?.message ?? String(reason));
  const described = describeError(reason);
  reportError({ source: "api", kind: "rejection", message: described.message, stack: described.stack, meta: { name: described.name, code: described.code } });
});

httpServer.listen(PORT, () => {
  // Open the cache connection now so the first real request does not pay for it,
  // and start honouring invalidations published by other instances.
  void warmRedis();
  startCacheInvalidationListener();
  // The day's problem exists from the moment the day does, not from the first
  // visitor: the first request of a day would otherwise pay for the pick, and
  // a day nobody visited would have no contest to backfill. Idempotent and
  // cached, so the timer costs one memory read most of the time.
  const materialiseToday = () => todayContest().catch((err) => console.error("daily contest:", err));
  void materialiseToday();
  setInterval(materialiseToday, 10 * 60_000).unref();
  // A road with no stages is a missing seed (scripts/seed-roadmap.ts) —
  // said once here, at boot, rather than as an empty page later.
  void checkRoadmapSeeded().catch((err) => console.error("roadmap check:", err));
  void checkStudyPlansSeeded().catch((err) => console.error("study plans check:", err));
  // Problem numbers ("1. Two Sum", lib/problem-numbers): any problem without
  // one gets the next. This is how a database gets its numbers at all — the
  // deploy that creates ProblemNumber restarts the API into this — and how a
  // problem added outside the API (a seed on the box) gets one. One indexed
  // read when there is nothing to number.
  void assignProblemNumbers()
    .then((given) => {
      if (given === 0) return;
      console.log(`[problems] numbered ${given} problem(s)`);
      forgetProblemNumbers();
    })
    .catch((err) => console.error("problem numbers:", err));
  // The reminder jobs (streak at risk, today's problem, the weekly digest).
  registerReminderJobs();
  registerJob(revokedSessionsSweep);
  // Yesterday's contest XP, paid as the new day's problem is assigned.
  registerJob(contestPayoutJob);
  // Battles: each tournament's entrants mailed 24 h and 1 h before the start.
  registerJob(tournamentRemindersJob);
  // The day's video and Short, at 10:00 IST once switched on.
  registerVideoJobs();
  // One roadmap lesson or CS note a day on Dev.to, canonical back here (off until DEVTO_API_KEY).
  registerCrosspostJobs();
  // New and changed public pages to IndexNow (Bing → ChatGPT search, Copilot), once a day.
  registerSearchPingJobs();
  startScheduler();
  // No socket survived the restart, and none said goodbye (lib/duels).
  void markActiveDuelsAbsent();
  // Resume analyses run in-process; a restart mid-run leaves rows queued or
  // running with nobody working them. Re-queue the young, fail the stale.
  void recoverAnalyses();
  void recoverSubmissionAnalyses();
  void recoverBugCoach();
  // Meaning-based search and the assistant's page lookup (services/semantic-index):
  // built in the background; until it is, both answer by words alone.
  startSemanticIndex();
  // Say at boot whether the code judge answers (lib/judge-engine): a wrong
  // JUDGE_URL or token otherwise shows up only as the first member's 503.
  void judgeVersion().then(async (version) => {
    if (!version) {
      console.error("[judge] NOT reachable at JUDGE_URL — every Run and Submit will answer 503 until it is");
      return;
    }
    const pch = await checkCppPch();
    console.log(`[judge] reachable (go-judge ${version}); precompiled C++ header: ${pch}`);
  });
  console.log(`🚀 Backend & WebSocket running on port: ${PORT}`);
  console.log(`   Auth:   POST /api/auth/login`);
  console.log(`   Me:     GET /api/me`);
  console.log(`   Problems: GET /api/problems`);
  console.log(`   Run:    POST /api/run`);
  console.log(`   Submit: POST /api/submit`);
  console.log(`   Leaderboard: GET /api/leaderboard`);
  console.log(`   Health: GET /health`);
});

/**
 * Drain on a deploy instead of dying mid-request.
 *
 * Railway sends SIGTERM and gives the old instance a moment before it is
 * killed. In that moment: stop accepting (the listener closes, idle keep-alive
 * connections with it), let in-flight responses finish, tell every socket the
 * server is going away, then release the database pool and the Redis
 * connections — the shared MySQL host counts each of the 25 slots, and a
 * connection that is simply abandoned holds its slot until wait_timeout.
 *
 * The fallback timer is unref()'d so it cannot itself keep the process alive
 * once everything else has wound down cleanly.
 */
let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} received, draining`);

  const fallback = setTimeout(() => {
    console.error("[shutdown] still busy after 10s, exiting anyway");
    process.exit(1);
  }, 10_000);
  fallback.unref();

  try {
    // io.close() disconnects every socket and closes the http server it is
    // attached to, resolving once existing requests have completed.
    await new Promise<void>((resolve) => void io.close(() => resolve()));
    await Promise.allSettled([prisma.$disconnect(), closeRedis()]);
    console.log("[shutdown] clean");
    process.exit(0);
  } catch (err) {
    console.error("[shutdown] error while draining:", err);
    process.exit(1);
  }
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
