"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { TokenSource, ConnectionState, RoomEvent, Track } from "livekit-client";
import type {
  RemoteParticipant,
  TranscriptionSegment,
  Participant,
} from "livekit-client";
import {
  SessionProvider,
  RoomAudioRenderer,
  StartAudio,
  useSession,
  useSessionContext,
  useRoomContext,
  useTrackToggle,
  useConnectionState,
} from "@livekit/components-react";

const AGENT_NAME = process.env.NEXT_PUBLIC_AGENT_NAME;
const TEXT_STREAM_TOPIC = "lk.agent.text";

// ─── Types ────────────────────────────────────────────────────────

interface ChatMessage {
  id: string;
  role: "agent" | "user";
  text: string;
  timestamp: number;
}

interface DispatchResult {
  roomName: string;
  participantIdentity: string;
  dispatched: boolean;
  dispatchId?: string;
}

type AgentState =
  | "idle"
  | "dispatching"
  | "connecting"
  | "listening"
  | "speaking"
  | "disconnected";

// ─── Voice Agent Content (inside SessionProvider) ─────────────────

function VoiceAgentContent({ onClose }: { onClose: () => void }) {
  const session = useSessionContext();
  const room = useRoomContext();
  const connectionState = useConnectionState();
  const microphoneToggle = useTrackToggle({ source: Track.Source.Microphone });

  const [agentState, setAgentState] = useState<AgentState>("connecting");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [agentSeen, setAgentSeen] = useState(false);
  const agentSeenRef = useRef(false);

  const markAgentSeen = useCallback(() => {
    if (!agentSeenRef.current) {
      agentSeenRef.current = true;
      setAgentSeen(true);
    }
  }, []);

  const hasAutoStarted = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto-start session with mic
  useEffect(() => {
    if (hasAutoStarted.current) return;
    hasAutoStarted.current = true;

    session
      .start({
        tracks: { microphone: { enabled: true } },
        roomConnectOptions: { maxRetries: 3 },
      })
      .catch((err) => {
        console.error("[HeyObserver] Session start error:", err);
        setAgentState("disconnected");
      });
  }, [session]);

  // Track connection state
  useEffect(() => {
    if (connectionState === ConnectionState.Disconnected && hasAutoStarted.current) {
      setAgentState("disconnected");
    }
  }, [connectionState]);

  // Detect agent join/leave
  useEffect(() => {
    if (!room) return;

    if (room.remoteParticipants.size > 0) {
      markAgentSeen();
    }

    const onJoin = (_p: RemoteParticipant) => {
      markAgentSeen();
    };
    const onLeave = (_p: RemoteParticipant) => {
      if (room.remoteParticipants.size === 0) {
        agentSeenRef.current = false;
        setAgentSeen(false);
      }
    };

    room.on(RoomEvent.ParticipantConnected, onJoin);
    room.on(RoomEvent.ParticipantDisconnected, onLeave);
    return () => {
      room.off(RoomEvent.ParticipantConnected, onJoin);
      room.off(RoomEvent.ParticipantDisconnected, onLeave);
    };
  }, [room]);

  // Update agent state for UI
  useEffect(() => {
    if (connectionState === ConnectionState.Disconnected) {
      setAgentState("disconnected");
    } else if (session.isConnected && agentSeen) {
      setAgentState("listening");
    } else if (session.isConnected) {
      setAgentState("connecting");
    }
  }, [connectionState, session.isConnected, agentSeen]);

  // Text stream handler (agent responses)
  useEffect(() => {
    if (!room || !session.isConnected) return;

    let registered = false;
    try {
      room.registerTextStreamHandler(
        TEXT_STREAM_TOPIC,
        async (reader) => {
          let fullText = "";
          const msgId = `stream-${Date.now()}`;

          for await (const chunk of reader) {
            if (typeof chunk === "string" && chunk.trim().startsWith("{")) {
              try {
                const parsed = JSON.parse(chunk);
                if (parsed.type) continue;
              } catch {}
            }

            markAgentSeen();
            fullText += chunk;
            setMessages((prev) => {
              const existing = prev.find((m) => m.id === msgId);
              if (existing) {
                return prev.map((m) =>
                  m.id === msgId ? { ...m, text: fullText } : m,
                );
              }
              return [
                ...prev,
                { id: msgId, role: "agent" as const, text: fullText, timestamp: Date.now() },
              ];
            });
          }
        },
      );
      registered = true;
    } catch {}

    return () => {
      if (registered) {
        try { room.unregisterTextStreamHandler(TEXT_STREAM_TOPIC); } catch {}
      }
    };
  }, [room, session.isConnected]);

  // LiveKit transcription events (STT)
  useEffect(() => {
    if (!room || !session.isConnected) return;

    const handleTranscription = (
      segments: TranscriptionSegment[],
      participant?: Participant,
    ) => {
      markAgentSeen();
      for (const segment of segments) {
        if (!segment.text?.trim()) continue;

        if (segment.text.trim().startsWith("{")) {
          try {
            const parsed = JSON.parse(segment.text);
            if (parsed.type) continue;
          } catch {}
        }

        const isAgent = participant?.identity?.includes("agent");
        const role = isAgent ? "agent" : "user";
        const msgId = `transcript-${participant?.identity || "unknown"}-${segment.id}`;

        setMessages((prev) => {
          const idx = prev.findIndex((m) => m.id === msgId);
          if (idx >= 0) {
            const updated = [...prev];
            updated[idx] = { ...updated[idx], text: segment.text };
            return updated;
          }
          return [
            ...prev,
            { id: msgId, role, text: segment.text, timestamp: Date.now() },
          ];
        });
      }
    };

    room.on(RoomEvent.TranscriptionReceived, handleTranscription);
    return () => {
      room.off(RoomEvent.TranscriptionReceived, handleTranscription);
    };
  }, [room, session.isConnected]);

  // Auto-scroll
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // Close handler
  const handleClose = useCallback(async () => {
    try {
      if (microphoneToggle.enabled) await microphoneToggle.toggle(false);
    } catch {}
    try {
      if (session.isConnected) await session.end();
    } catch {}
    onClose();
  }, [session, microphoneToggle, onClose]);

  const statusColor =
    agentState === "listening" || agentState === "speaking"
      ? "bg-green-500"
      : agentState === "connecting" || agentState === "dispatching"
        ? "bg-yellow-500"
        : agentState === "disconnected"
          ? "bg-red-500"
          : "bg-gray-500";

  const statusLabel =
    agentState === "listening"
      ? "Listening..."
      : agentState === "speaking"
        ? "Speaking..."
        : agentState === "connecting"
          ? "Waiting for agent..."
          : agentState === "disconnected"
            ? "Disconnected"
            : "Idle";

  return (
    <div className="flex h-[600px] flex-col rounded-2xl border border-gray-800 bg-gray-900/80 overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-gray-800 px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-purple-600 text-white text-sm font-bold">
            HO
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">Hey Observer</h3>
            <div className="flex items-center gap-1.5">
              <div className={`h-2 w-2 rounded-full ${statusColor}`} />
              <span className="text-xs text-gray-400">{statusLabel}</span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {session.isConnected && (
            <button
              onClick={() => microphoneToggle.toggle()}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium text-white ${
                microphoneToggle.enabled
                  ? "bg-red-600 hover:bg-red-700"
                  : "bg-green-600 hover:bg-green-700"
              }`}
            >
              {microphoneToggle.enabled ? "Mute" : "Unmute"}
            </button>
          )}
          <button
            onClick={handleClose}
            className="rounded-lg bg-gray-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-600"
          >
            Close
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
        {messages.length === 0 && (
          <div className="flex h-full items-center justify-center">
            <p className="text-sm text-gray-500">
              {agentState === "connecting"
                ? "Waiting for agent to join..."
                : agentState === "listening"
                  ? "Start speaking — the agent is listening"
                  : "Connecting..."}
            </p>
          </div>
        )}
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                msg.role === "agent"
                  ? "bg-purple-900/40 text-purple-100 rounded-bl-sm"
                  : "bg-blue-600 text-white rounded-br-sm"
              }`}
            >
              <div className="mb-1 text-[10px] font-medium opacity-60">
                {msg.role === "agent" ? "Observer Agent" : "You"}
              </div>
              {msg.text}
            </div>
          </div>
        ))}
        <div ref={messagesEndRef} />
      </div>

      {/* Waveform indicator */}
      {(agentState === "listening" || agentState === "speaking") && (
        <div className="flex items-center justify-center gap-1 border-t border-gray-800 py-3">
          {[10, 16, 20, 14, 10].map((h, i) => (
            <div
              key={i}
              className="w-[3px] rounded-sm bg-purple-500"
              style={{
                height: h,
                animation: `pulse 0.8s ease-in-out ${i * 0.1}s infinite alternate`,
              }}
            />
          ))}
          <span className="ml-2 text-xs text-purple-400">
            {agentState === "listening" ? "Listening..." : "Speaking..."}
          </span>
        </div>
      )}
    </div>
  );
}

// ─── Session Wrapper ──────────────────────────────────────────────

function VoiceAgentSession({
  dispatchResult,
  onClose,
}: {
  dispatchResult: DispatchResult;
  onClose: () => void;
}) {
  const tokenSource = useMemo(() => {
    let cached: {
      serverUrl: string;
      roomName: string;
      participantToken: string;
      participantName: string;
    } | null = null;

    return TokenSource.custom(async () => {
      if (cached) return cached;

      const params = new URLSearchParams({
        roomName: dispatchResult.roomName,
        participantIdentity: dispatchResult.participantIdentity,
      });

      const res = await fetch(
        `/api/voice-agent/getToken?${params.toString()}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );

      if (!res.ok) throw new Error(`Token fetch failed: ${res.status}`);
      cached = await res.json();
      return cached!;
    });
  }, [dispatchResult.roomName, dispatchResult.participantIdentity]);

  const session = useSession(tokenSource);

  return (
    <SessionProvider session={session}>
      <VoiceAgentContent onClose={onClose} />
      <StartAudio label="Start Audio" />
      <RoomAudioRenderer />
    </SessionProvider>
  );
}

// ─── Page ─────────────────────────────────────────────────────────

export default function Home() {
  const [dispatchResult, setDispatchResult] = useState<DispatchResult | null>(
    null,
  );
  const [isDispatching, setIsDispatching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activate = useCallback(async () => {
    setIsDispatching(true);
    setError(null);

    try {
      const res = await fetch("/api/voice-agent/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentName: AGENT_NAME }),
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Dispatch failed");
      }

      const result: DispatchResult = await res.json();
      setDispatchResult(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setIsDispatching(false);
    }
  }, []);

  const close = useCallback(() => {
    if (dispatchResult?.roomName) {
      fetch("/api/voice-agent/dispatch", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomName: dispatchResult.roomName }),
      }).catch(() => {});
    }
    setDispatchResult(null);
  }, [dispatchResult]);

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <h1 className="mb-2 text-3xl font-bold">Hey Observer</h1>
      <p className="mb-1 text-gray-400">
        Voice assistant — dispatches agent &quot;{AGENT_NAME || "not set"}&quot;
        into a LiveKit Cloud room.
      </p>
      <p className="mb-8 text-xs text-gray-600">
        Agent name from NEXT_PUBLIC_AGENT_NAME in .env.local
      </p>

      {!dispatchResult ? (
        <div className="space-y-4">
          <button
            onClick={activate}
            disabled={isDispatching}
            className="rounded-xl bg-purple-600 px-6 py-3 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-50"
          >
            {isDispatching ? "Dispatching agent..." : "Activate Hey Observer"}
          </button>

          {error && (
            <div className="rounded-lg border border-red-800 bg-red-900/30 p-4 text-sm text-red-300">
              {error}
            </div>
          )}

          {!AGENT_NAME && (
            <div className="rounded-lg border border-yellow-800 bg-yellow-900/30 p-4 text-sm text-yellow-300">
              NEXT_PUBLIC_AGENT_NAME is not set in .env.local — set it to
              &quot;dge-cloud-agent&quot; and restart the dev server.
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-xs text-gray-500">
            <span>Room: {dispatchResult.roomName}</span>
            <span>|</span>
            <span>Dispatch ID: {dispatchResult.dispatchId || "n/a"}</span>
          </div>
          <VoiceAgentSession
            dispatchResult={dispatchResult}
            onClose={close}
          />
        </div>
      )}

      <div className="mt-8 rounded-lg border border-gray-800 bg-gray-900/50 p-4 text-xs text-gray-500">
        <p className="font-medium text-gray-400 mb-2">How it works:</p>
        <ol className="list-decimal list-inside space-y-1">
          <li>Click &quot;Activate&quot; → dispatches your agent via LiveKit Cloud API</li>
          <li>Frontend joins the same room with mic enabled</li>
          <li>Agent joins → you see &quot;Listening...&quot;</li>
          <li>Speak → agent transcribes (STT) and responds (TTS + text stream)</li>
          <li>Chat bubbles show the full conversation</li>
        </ol>
      </div>
    </main>
  );
}
