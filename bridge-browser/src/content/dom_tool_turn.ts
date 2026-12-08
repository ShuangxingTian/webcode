import type {
  ToolRequestRegistry,
  ToolRequestTurn,
  UnflushedRequestBatch,
} from "./tool_request_registry";

export interface DomToolTurnLocation {
  conversationKey: string;
  messageIndex: number;
}

interface ActiveDomToolTurn {
  conversationKey: string;
  messageElement: Element;
  messageIndex: number;
  requests: ToolRequestTurn;
  turnId: number;
}

type CanYieldTurnCheck = (unflushedIds: readonly string[]) => boolean;

/**
 * Keeps the active DOM tool turn stable while one assistant message grows across streaming scans.
 *
 * Each distinct assistant message element receives a monotonically increasing `turnId` so repeated
 * identical tool calls (e.g. re-running the same `pytest` command) never collide on `requestKey`
 * even when a site virtualizes older messages and keeps `messages.length - 1` constant.
 */
export class DomToolTurnController {
  private activeTurn: ActiveDomToolTurn | null = null;
  private readonly pendingTurns: ActiveDomToolTurn[] = [];
  private readonly messageTurnIds = new WeakMap<Element, number>();
  private nextTurnId = 1;
  private hasDeferredMessage = false;

  public constructor(
    private readonly requestRegistry: ToolRequestRegistry,
    private readonly canYieldTurn?: CanYieldTurnCheck
  ) {}

  /**
   * Observe the latest rendered assistant message and report whether it belongs to the active turn.
   */
  public observeMessage(
    messageElement: Element,
    location: DomToolTurnLocation,
    viewingVirtualizedHistory: boolean
  ): boolean {
    if (this.activeTurn?.conversationKey !== location.conversationKey) {
      this.activeTurn = null;
      this.pendingTurns.length = 0;
      this.hasDeferredMessage = false;
    }

    const matchingTurn = this.getActiveTurn(messageElement, location, viewingVirtualizedHistory);
    if (matchingTurn) {
      matchingTurn.messageElement = messageElement;
      matchingTurn.messageIndex = location.messageIndex;
      this.messageTurnIds.set(messageElement, matchingTurn.turnId);
      this.hasDeferredMessage = false;
      return true;
    }

    const activeBatch = this.activeTurn?.requests.getUnflushedBatch();
    if (activeBatch?.hasRequests) {
      if (viewingVirtualizedHistory || !this.canYieldTurn?.(activeBatch.ids)) {
        this.hasDeferredMessage = true;
        return false;
      }
      if (this.activeTurn) {
        this.pendingTurns.push(this.activeTurn);
      }
    }

    if (viewingVirtualizedHistory) {
      return false;
    }

    const turnId = this.getOrAssignTurnId(messageElement);
    this.activeTurn = {
      conversationKey: location.conversationKey,
      messageElement,
      messageIndex: location.messageIndex,
      requests: this.requestRegistry.createTurn(),
      turnId,
    };
    this.hasDeferredMessage = false;
    return true;
  }

  public getStableMessageIndex(messageElement: Element, fallbackIndex: number): number {
    return this.messageTurnIds.get(messageElement) ?? this.activeTurn?.turnId ?? fallbackIndex;
  }

  public hasPendingTurn(): boolean {
    return this.hasDeferredMessage || this.pendingTurns.some((turn) => turn.requests.getUnflushedBatch().isComplete);
  }

  /**
   * Record the current identity for a code-block slot in the active message.
   */
  public recordRequest(codeBlockIndex: number, requestKey: string): void {
    this.activeTurn?.requests.set(codeBlockIndex, requestKey);
  }

  public getUnflushedBatch(): UnflushedRequestBatch {
    for (const turn of this.pendingTurns) {
      const batch = turn.requests.getUnflushedBatch();
      if (batch.isComplete) {
        return batch;
      }
    }
    const activeBatch = this.activeTurn?.requests.getUnflushedBatch();
    if (activeBatch?.hasRequests) {
      return activeBatch;
    }
    for (const turn of this.pendingTurns) {
      const batch = turn.requests.getUnflushedBatch();
      if (batch.hasRequests) {
        return batch;
      }
    }
    return createEmptyBatch();
  }

  /**
   * Release a turn after its delivered request keys have been marked flushed in the registry.
   */
  public finalizeRequests(requestKeys: readonly string[]): void {
    for (let i = this.pendingTurns.length - 1; i >= 0; i -= 1) {
      const turn = this.pendingTurns[i];
      if (turn.requests.hasAny(requestKeys) && !turn.requests.getUnflushedBatch().hasRequests) {
        this.pendingTurns.splice(i, 1);
      }
    }
    if (!this.activeTurn?.requests.hasAny(requestKeys)) {return;}
    if (this.activeTurn.requests.getUnflushedBatch().hasRequests) {return;}
    this.activeTurn = null;
  }

  public reset(): void {
    this.activeTurn = null;
    this.pendingTurns.length = 0;
    this.hasDeferredMessage = false;
  }

  private getOrAssignTurnId(messageElement: Element): number {
    const existing = this.messageTurnIds.get(messageElement);
    if (existing !== undefined) {return existing;}
    const assigned = this.nextTurnId++;
    this.messageTurnIds.set(messageElement, assigned);
    return assigned;
  }

  private getActiveTurn(
    messageElement: Element,
    location: DomToolTurnLocation,
    viewingVirtualizedHistory: boolean
  ): ActiveDomToolTurn | null {
    const activeTurn = this.activeTurn;
    if (activeTurn?.conversationKey !== location.conversationKey) {
      return null;
    }

    if (activeTurn.messageElement === messageElement) {
      return activeTurn;
    }

    if (activeTurn.messageIndex !== location.messageIndex) {
      return null;
    }

    if (!viewingVirtualizedHistory) {
      return activeTurn;
    }

    return !activeTurn.messageElement.isConnected ? activeTurn : null;
  }
}

function createEmptyBatch(): UnflushedRequestBatch {
  return {
    completedCount: 0,
    hasRequests: false,
    ids: [],
    isComplete: false,
    totalCount: 0,
  };
}
