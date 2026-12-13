import type { OutboxEventHandler } from "./outbox.service";

const registry = new Map<string, OutboxEventHandler>();

export function registerOutboxHandler(eventType: string, handler: OutboxEventHandler): void {
  registry.set(eventType, handler);
}

export function getOutboxHandlers(): ReadonlyMap<string, OutboxEventHandler> {
  return registry;
}
