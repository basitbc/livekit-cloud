import { NextResponse } from "next/server";
import { RoomServiceClient, AgentDispatchClient } from "livekit-server-sdk";

const API_KEY = process.env.LIVEKIT_API_KEY;
const API_SECRET = process.env.LIVEKIT_API_SECRET;
const LIVEKIT_URL = process.env.LIVEKIT_URL;

function getHttpUrl(wsUrl: string): string {
  return wsUrl.replace("wss://", "https://").replace("ws://", "http://");
}

export const revalidate = 0;

export async function POST(req: Request) {
  try {
    if (!LIVEKIT_URL) throw new Error("LIVEKIT_URL is not defined");
    if (!API_KEY) throw new Error("LIVEKIT_API_KEY is not defined");
    if (!API_SECRET) throw new Error("LIVEKIT_API_SECRET is not defined");

    const body = await req.json();
    const { agentName } = body;

    if (!agentName) {
      return NextResponse.json(
        { error: "agentName is required" },
        { status: 400 },
      );
    }

    const roomName = `test-room-${Date.now()}`;
    const participantIdentity = `test-user-${crypto.randomUUID().slice(0, 8)}`;

    const metadata = JSON.stringify({
      agenda_id: "test-agenda",
      agenda_title: "Test Agenda Item",
      platform_entity: "DGE",
    });

    const httpUrl = getHttpUrl(LIVEKIT_URL);
    const roomService = new RoomServiceClient(httpUrl, API_KEY, API_SECRET);

    // Create room
    await roomService.createRoom({
      name: roomName,
      emptyTimeout: 5 * 60,
    });

    // Dispatch agent
    let dispatchId: string | undefined;
    const agentDispatch = new AgentDispatchClient(httpUrl, API_KEY, API_SECRET);
    try {
      const dispatch = await agentDispatch.createDispatch(roomName, agentName, {
        metadata,
      });
      dispatchId = dispatch.id;
    } catch (err) {
      console.error("Agent dispatch failed:", err);
      return NextResponse.json(
        { error: "Failed to dispatch agent", details: String(err) },
        { status: 500 },
      );
    }

    return NextResponse.json({
      roomName,
      participantIdentity,
      dispatched: true,
      dispatchId,
    });
  } catch (error) {
    console.error("Dispatch error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 },
    );
  }
}

export async function DELETE(req: Request) {
  try {
    if (!LIVEKIT_URL || !API_KEY || !API_SECRET) {
      return NextResponse.json({ error: "Not configured" }, { status: 500 });
    }

    const { roomName } = await req.json();
    if (!roomName) {
      return NextResponse.json(
        { error: "roomName is required" },
        { status: 400 },
      );
    }

    const httpUrl = getHttpUrl(LIVEKIT_URL);
    const roomService = new RoomServiceClient(httpUrl, API_KEY, API_SECRET);
    await roomService.deleteRoom(roomName);

    return NextResponse.json({ deleted: true, roomName });
  } catch {
    return NextResponse.json({ deleted: false });
  }
}
