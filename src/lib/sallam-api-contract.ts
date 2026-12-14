/**
 * SALLAM API v1 shared wire contracts.
 *
 * Keep these transport types platform-neutral: Web, Android and Windows
 * clients must implement the same JSON shapes.
 */

export type ApiSuccess<T> = {
  success: true;
  data: T;
  error: null;
  requestId?: string;
};

export type ApiFailure = {
  success: false;
  data: null;
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
  requestId?: string;
};

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export type DevicePlatform = "WEB" | "ANDROID" | "WINDOWS";

export type DeviceDescriptor = {
  platform: DevicePlatform;
  installationId: string;
  name?: string;
  appVersion?: string;
};

export type RegistrationStartRequest = {
  username: string;
  displayName: string;
  email: string;
  phone: string;
  password: string;
};

export type RegistrationStartResponse = {
  registrationId: string;
  emailChallengeId: string;
  phoneChallengeId: string;
  expiresAt: string;
};

export type VerifyChallengeRequest = {
  registrationId: string;
  challengeId: string;
  code: string;
};

export type RegistrationCompleteRequest = {
  registrationId: string;
  device: DeviceDescriptor;
};

export type AuthSessionResponse = {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  user: PublicUser;
};

export type PublicUser = {
  id: string;
  username: string;
  displayName: string;
  email?: string;
  phone?: string;
  avatarUrl?: string;
  bio?: string;
};

export type MessageKind =
  | "TEXT"
  | "IMAGE"
  | "VIDEO"
  | "AUDIO"
  | "VOICE"
  | "FILE"
  | "SYSTEM";

export type MessageCursor = {
  createdAt: string;
  id: string;
};

export type SendMessageRequest = {
  conversationId: string;
  clientMessageId: string;
  kind: MessageKind;
  text?: string;
  replyToId?: string;
  attachmentIds?: string[];
};

export type MessageDto = {
  id: string;
  conversationId: string;
  senderId: string;
  clientMessageId: string;
  kind: MessageKind;
  text?: string;
  replyToId?: string;
  createdAt: string;
  editedAt?: string;
  deletedAt?: string;
};

export type RealtimeClientEvent =
  | {
      action: "message:send";
      requestId: string;
      payload: SendMessageRequest;
    }
  | {
      action: "message:ack";
      requestId: string;
      payload: { messageId: string; status: "DELIVERED" | "READ" };
    }
  | {
      action: "typing";
      requestId: string;
      payload: { conversationId: string; isTyping: boolean };
    }
  | {
      action: "sync:resume";
      requestId: string;
      payload: { conversationId: string; after?: MessageCursor };
    };

export type RealtimeServerEvent =
  | {
      event: "message:created";
      requestId?: string;
      payload: MessageDto;
    }
  | {
      event: "message:receipt";
      payload: {
        messageId: string;
        userId: string;
        status: "DELIVERED" | "READ";
        occurredAt: string;
      };
    }
  | {
      event: "presence:changed";
      payload: {
        userId: string;
        status: "ONLINE" | "OFFLINE";
        lastSeenAt?: string;
      };
    }
  | {
      event: "typing:changed";
      payload: {
        conversationId: string;
        userId: string;
        isTyping: boolean;
      };
    }
  | {
      event: "sync:required";
      payload: { conversationId: string; reason: "RECONNECT" | "GAP" };
    }
  | {
      event: "error";
      requestId?: string;
      payload: { code: string; message: string };
    };
