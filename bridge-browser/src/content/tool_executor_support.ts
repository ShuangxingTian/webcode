import { normalizeToolResultData, type ToolResultData } from "../modules/tool_result";

export class ExecutionLane<T> {
  private readonly queue: T[] = [];
  private running = false;

  public constructor(private readonly worker: (request: T) => Promise<void>) {}

  public enqueue(request: T): void {
    this.queue.push(request);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.running) {return;}
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const request = this.queue.shift();
        if (request !== undefined) {
          await this.worker(request);
        }
      }
    } finally {
      this.running = false;
      if (this.queue.length > 0) {
        void this.drain();
      }
    }
  }
}

export interface ToolExecutionResponse {
  success: boolean;
  error?: string;
  data?: unknown;
}

export function formatSuccessfulResult(_toolName: string, data: unknown): ToolResultData {
  return normalizeToolResultData(data, "");
}

export function normalizeToolResponse(response: unknown): ToolExecutionResponse {
  if (!isRecord(response)) {
    return { success: false, error: "Tool execution failed." };
  }

  return {
    success: response.success === true,
    error: typeof response.error === "string" ? response.error : undefined,
    data: response.data,
  };
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
