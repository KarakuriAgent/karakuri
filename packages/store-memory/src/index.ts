import type { ChatMessage, MessageRepo, Repository, SecretStore, Session, SessionRepo, Settings, SettingsRepo, Stores } from "@karakuri/core";

const clone = <T>(v: T): T => structuredClone(v);

class MemoryRepo<T extends { id: string }> implements Repository<T> {
  protected readonly items = new Map<string, T>();
  async list() {
    return [...this.items.values()].map(clone).sort((a, b) => a.id.localeCompare(b.id));
  }
  async get(id: string) {
    const v = this.items.get(id);
    return v ? clone(v) : null;
  }
  async upsert(value: T) {
    this.items.set(value.id, clone(value));
    return value;
  }
  async delete(id: string) {
    return this.items.delete(id);
  }
}

class MemorySessionRepo extends MemoryRepo<Session> implements SessionRepo {
  override async list() {
    return [...this.items.values()].map(clone).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async listByAgent(agentId: string) {
    return (await this.list()).filter((s) => s.agentId === agentId);
  }
}

class MemoryMessageRepo implements MessageRepo {
  private readonly items: ChatMessage[] = [];
  async append(messages: ChatMessage[]) {
    for (const m of messages) {
      const i = this.items.findIndex((x) => x.id === m.id);
      if (i >= 0) this.items[i] = clone(m);
      else this.items.push(clone(m));
    }
  }
  async listBySession(sessionId: string) {
    return this.items.filter((m) => m.sessionId === sessionId).map(clone);
  }
  async deleteBySession(sessionId: string) {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i]!.sessionId === sessionId) this.items.splice(i, 1);
  }
}

class MemorySettingsRepo implements SettingsRepo {
  private value: Settings = {};
  async get() {
    return clone(this.value);
  }
  async update(patch: Partial<Settings>) {
    const next: Settings = { ...this.value, ...patch };
    for (const k of Object.keys(next) as (keyof Settings)[]) if (next[k] === undefined) delete next[k];
    this.value = next;
    return clone(next);
  }
}

class MemorySecretStore implements SecretStore {
  private readonly items = new Map<string, string>();
  async get(ref: string) {
    return this.items.get(ref);
  }
  async set(ref: string, value: string) {
    this.items.set(ref, value);
  }
  async delete(ref: string) {
    this.items.delete(ref);
  }
  async has(ref: string) {
    return this.items.has(ref);
  }
}

export function createMemoryStores(): Stores {
  return {
    providers: new MemoryRepo(),
    models: new MemoryRepo(),
    agents: new MemoryRepo(),
    sessions: new MemorySessionRepo(),
    messages: new MemoryMessageRepo(),
    settings: new MemorySettingsRepo(),
    secrets: new MemorySecretStore(),
  };
}
