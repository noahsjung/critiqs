import { beforeEach, mock, onTestFinished } from "bun:test";

export function mockModule(id: string, overrides: object) {
  beforeEach(async () => {
    // Bun updates live exports in place. Copy their values before installing the mock.
    const original = { ...(await import(id)) };
    onTestFinished(async () => {
      await mock.module(id, () => original);
    });
    await mock.module(id, () => ({ ...original, ...overrides }));
  });
}

export function restoreAfterTest<T extends object>(target: T, key: keyof T) {
  const original = Object.getOwnPropertyDescriptor(target, key);
  onTestFinished(() => {
    if (original) Object.defineProperty(target, key, original);
    else Reflect.deleteProperty(target, key);
  });
}
