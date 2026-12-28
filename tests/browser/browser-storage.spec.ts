import { test, expect, type Page } from "@playwright/test";

async function loaded(page: Page): Promise<void> {
  await page.goto("/tests/browser/browser-storage.html");
  await page.waitForFunction(() => !!window.storageLab);
}
test.beforeEach(async ({ page }) => loaded(page));

async function pendingWrite(page: Page): Promise<void> {
  await page.evaluate(() => {
    const lab = window.storageLab;
    lab.port = lab.create({ scope: "scope" });
    lab.observe(lab.port.set("k", "written"));
  });
}
async function state(page: Page, expected: string): Promise<void> {
  await expect
    .poll(() => page.evaluate(() => window.storageLab.probe.state))
    .toBe(expected);
}

test("construction needs no IndexedDB but operations reject when it is absent", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const create = window.storageLab.create;
      Object.defineProperty(window, "indexedDB", { value: undefined });
      const port = create({ scope: "scope" });
      return port.get("k").then(
        () => "wrong",
        () => "rejected",
      );
    }),
  ).toBe("rejected");
});

test("browser denial rejects without fallback", async ({ page }) => {
  expect(
    await page.evaluate(async () => {
      indexedDB.open = () => {
        throw new DOMException("Denied", "SecurityError");
      };
      return window.storageLab
        .create({ scope: "scope" })
        .get("k")
        .then(
          () => false,
          () => true,
        );
    }),
  ).toBe(true);
});

test("a hung open times out and its late connection is adopted", async ({
  page,
}) => {
  await page.clock.install();
  await page.evaluate(() => window.storageLab.holdTerminal("open"));
  await pendingWrite(page);
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await page.clock.runFor(5000);
  await state(page, "rejected");
  await page.evaluate(() => {
    const lab = window.storageLab;
    lab.openCalls = 0;
    indexedDB.open = () => {
      lab.openCalls++;
      throw new Error("No second open while the first is pending");
    };
    lab.observe(
      Promise.all(Array.from({ length: 20 }, () => lab.port!.get("k"))),
    );
  });
  await state(page, "rejected");
  expect(await page.evaluate(() => window.storageLab.openCalls)).toBe(0);
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      lab.held.release();
      indexedDB.open = () => {
        throw new Error("The adopted connection should be reused");
      };
      const port = lab.create({ scope: "scope" });
      await port.set("k", "late");
      return port.get("k");
    }),
  ).toBe("late");
});

test("get without a generation is readonly and creates no generation", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      const modes: (IDBTransactionMode | undefined)[] = [];
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (
        this: IDBDatabase,
        stores,
        mode,
        options,
      ) {
        modes.push(mode);
        return original.call(this, stores, mode, options);
      } as typeof original;
      const value = await lab.create({ scope: "scope" }).get("k");
      return [value, (await lab.raw(lab.generations, "scope")) ?? null, modes];
    }),
  ).toEqual([null, null, ["readonly", "readonly"]]);
  expect(
    await page.evaluate(async () => {
      const create = window.storageLab.create;
      const a = create({ scope: "empty-account" });
      await a.get("k");
      await create({ scope: "empty-account" }).clear();
      return a.set("k", "must not return").then(
        () => false,
        () => true,
      );
    }),
  ).toBe(true);
});

test("get binds an existing generation and returns the exact string", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      await lab.create({ scope: "scope" }).clear();
      await lab.create({ scope: "scope" }).set("k", "  exact\n");
      return lab.create({ scope: "scope" }).get("k");
    }),
  ).toBe("  exact\n");
});

test("ordinary writes never create a generation", async ({ page }) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      const port = lab.create({ scope: "scope" });
      await port.set("k", "old");
      const before = await lab.raw(lab.generations, "scope");
      await port.compareAndSet("k", "old", "new");
      await port.remove("k");
      return [
        before ?? null,
        (await lab.raw(lab.generations, "scope")) ?? null,
        await port.get("k"),
      ];
    }),
  ).toEqual([null, null, null]);
});

test("a present different generation refuses a bound reader and writer", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      const a = lab.create({ scope: "scope" });
      const b = lab.create({ scope: "scope" });
      await a.set("k", "old");
      await b.get("k");
      await a.clear();
      return [
        await b.get("k").then(
          () => false,
          () => true,
        ),
        await b.set("k", "revived").then(
          () => false,
          () => true,
        ),
      ];
    }),
  ).toEqual([true, true]);
});

test("ordinary operations preserve strings and request strict write durability", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const modes: (string | undefined)[] = [];
      const original = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (
        this: IDBDatabase,
        stores,
        mode,
        options,
      ) {
        if (mode === "readwrite") modes.push(options?.durability);
        return original.call(this, stores, mode, options);
      } as typeof original;
      const port = window.storageLab.create({ scope: "scope" });
      await port.set("k", "old");
      const cas = await port.compareAndSet("k", "old", "new");
      const value = await port.get("k");
      await port.remove("k");
      return [cas, value, await port.get("k"), modes];
    }),
  ).toEqual([true, "new", null, ["strict", "strict", "strict"]]);
});

test("CAS mismatch returns false without overwriting", async ({ page }) => {
  expect(
    await page.evaluate(async () => {
      const port = window.storageLab.create({ scope: "scope" });
      await port.set("k", "held");
      return [
        await port.compareAndSet("k", null, "other"),
        await port.get("k"),
      ];
    }),
  ).toEqual([false, "held"]);
});

test("two real tabs cannot both commit the same expected value", async ({
  page,
  context,
}) => {
  await page.evaluate(() =>
    window.storageLab.create({ scope: "scope" }).set("k", "old"),
  );
  const other = await context.newPage();
  await loaded(other);
  const results = await Promise.all(
    [page, other].map((tab, index) =>
      tab.evaluate(
        async (value) =>
          window.storageLab
            .create({ scope: "scope" })
            .compareAndSet("k", "old", value),
        `tab-${index}`,
      ),
    ),
  );
  expect(results.sort()).toEqual([false, true]);
});

test("structural scope and key addressing prevents prefix collisions", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const a = window.storageLab.create({ scope: "a" });
      const b = window.storageLab.create({ scope: "a/b" });
      await a.set("b/k", "first");
      await b.set("k", "second");
      await a.clear();
      return b.get("k");
    }),
  ).toBe("second");
});

test("quota rejection does not break readonly get on an empty store", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const port = window.storageLab.create({ scope: "scope" });
      await port.get("k");
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = () => {
        throw new DOMException("Full", "QuotaExceededError");
      };
      const rejected = await port.set("k", "x").then(
        () => false,
        () => true,
      );
      const value = await port.get("k");
      IDBObjectStore.prototype.put = original;
      return [rejected, value];
    }),
  ).toEqual([true, null]);
});

test("native asynchronous quota failure preserves the old record and readonly reads", async ({
  page,
}) => {
  const session = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  try {
    await session.send("Storage.overrideQuotaForOrigin", {
      origin,
      quotaSize: 1024 * 1024,
    });
    const quota = await session.send("Storage.getUsageAndQuota", { origin });
    expect(quota.overrideActive).toBe(true);
    expect(quota.quota).toBe(1024 * 1024);
    await page.evaluate(async () => {
      const lab = window.storageLab;
      lab.port = lab.create({ scope: "scope" });
      await lab.port.set("k", "old");
    });
    const result = await page.evaluate(async () => {
      const lab = window.storageLab;
      const port = lab.port!;
      let putReturned = false;
      let quotaError = "";
      let quotaWasAsync = false;
      let aborted = false;
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (
        this: IDBObjectStore,
        value: unknown,
        key?: IDBValidKey,
      ): IDBRequest<IDBValidKey> {
        const request = original.call(this, value, key);
        const tx = this.transaction;
        request.addEventListener("error", () => {
          if (request.error?.name === "QuotaExceededError") {
            quotaError = request.error.name;
            quotaWasAsync = putReturned;
          }
        });
        tx.addEventListener("abort", () => {
          aborted = true;
          if (tx.error?.name === "QuotaExceededError") {
            quotaError = tx.error.name;
            quotaWasAsync = putReturned;
          }
        });
        putReturned = true;
        return request;
      };
      try {
        const outcome = await port.set("k", "x".repeat(2 * 1024 * 1024)).then(
          () => "fulfilled",
          () => "rejected",
        );
        // Native abort observers may run after the adapter's rejection callback.
        const preserved = (await port.get("k")) === "old";
        const raw = (await lab.raw(lab.records, ["scope", "k"])) === "old";
        return {
          outcome,
          putReturned,
          quotaError,
          quotaWasAsync,
          aborted,
          preserved,
          raw,
        };
      } finally {
        IDBObjectStore.prototype.put = original;
      }
    });
    expect(result).toEqual({
      outcome: "rejected",
      putReturned: true,
      quotaError: "QuotaExceededError",
      quotaWasAsync: true,
      aborted: true,
      preserved: true,
      raw: true,
    });
  } finally {
    try {
      await session.send("Storage.overrideQuotaForOrigin", { origin });
    } finally {
      await session.detach();
    }
  }
});

test("corrupt core JSON stays opaque to the adapter", async ({ page }) => {
  expect(
    await page.evaluate(async () => {
      const port = window.storageLab.create({ scope: "scope" });
      await port.set("k", "{not-json");
      return port.get("k");
    }),
  ).toBe("{not-json");
});

test("an unexpected record type rejects without destructive repair", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      const port = lab.create({ scope: "scope" });
      await port.set("k", "text");
      await lab.raw(lab.records, ["scope", "k"], "put", 42);
      return [
        await port.get("k").then(
          () => false,
          () => true,
        ),
        await lab.raw(lab.records, ["scope", "k"]),
      ];
    }),
  ).toEqual([true, 42]);
});

test("disposing a client does not cancel a draft save already started", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      const port = lab.create({ scope: "scope" });
      const client = lab.client(port);
      await client.ready;
      const original = IDBDatabase.prototype.transaction;
      let start!: () => void;
      const started = new Promise<void>((resolve) => {
        start = resolve;
      });
      IDBDatabase.prototype.transaction = function (
        this: IDBDatabase,
        stores,
        mode,
        options,
      ) {
        const tx = original.call(this, stores, mode, options);
        if (mode === "readwrite") start();
        return tx;
      } as typeof original;
      const saving = client.setDraft("Last draft");
      await started;
      client.dispose();
      await saving;
      const saved = await port.get(
        JSON.stringify(["waypoint", "account", "chat"]),
      );
      return saved && (JSON.parse(saved) as { draft: string }).draft;
    }),
  ).toBe("Last draft");
});

test("clear revokes a write that was waiting for the shared open", async ({
  page,
}) => {
  await page.evaluate(() => {
    const lab = window.storageLab;
    lab.holdTerminal("open");
    lab.port = lab.create({ scope: "scope" });
    lab.observe(lab.port.set("k", "late"));
  });
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      const clearing = lab.port!.clear();
      lab.held.release();
      await clearing;
      return lab.create({ scope: "scope" }).get("k");
    }),
  ).toBe(null);
  await state(page, "rejected");
});

test("each tab's own clear revokes a write waiting for its first open", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await loaded(other);
  await page.evaluate(() => window.storageLab.holdTerminal("open"));
  await pendingWrite(page);
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await other.evaluate(async () => {
    const lab = window.storageLab;
    lab.port = lab.create({ scope: "scope" });
    await lab.port.clear();
  });
  expect(
    await other.evaluate(() =>
      window.storageLab.create({ scope: "scope" }).get("k"),
    ),
  ).toBe(null);
  await page.evaluate(async () => {
    const lab = window.storageLab;
    const clearing = lab.port!.clear();
    lab.held.release();
    await clearing;
  });
  await state(page, "rejected");
  expect(
    await Promise.all(
      [page, other].map((tab) =>
        tab.evaluate(() =>
          window.storageLab.create({ scope: "scope" }).get("k"),
        ),
      ),
    ),
  ).toEqual([null, null]);
  expect(
    await Promise.all(
      [page, other].map((tab) =>
        tab.evaluate(() =>
          window.storageLab.port!.set("k", "revived").then(
            () => false,
            () => true,
          ),
        ),
      ),
    ),
  ).toEqual([true, true]);
  expect(
    await other.evaluate(() =>
      window.storageLab.create({ scope: "scope" }).get("k"),
    ),
  ).toBe(null);
});

test("an old binding still clears data after another handle changed generation", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const create = window.storageLab.create;
      const a = create({ scope: "scope" });
      const b = create({ scope: "scope" });
      await a.set("k", "old");
      await b.get("k");
      await b.clear();
      await create({ scope: "scope" }).set("k", "new login");
      await a.clear();
      return create({ scope: "scope" }).get("k");
    }),
  ).toBe(null);
});

test("the same account can sign in with a new handle after clear", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const create = window.storageLab.create;
      const old = create({ scope: "scope" });
      await old.set("k", "old");
      await old.clear();
      const current = create({ scope: "scope" });
      await current.set("k", "new");
      return current.get("k");
    }),
  ).toBe("new");
});

test("repeating a successful clear deletes new sign-in data too", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const create = window.storageLab.create;
      const old = create({ scope: "scope" });
      await old.clear();
      await create({ scope: "scope" }).set("k", "new login");
      await old.clear();
      return create({ scope: "scope" }).get("k");
    }),
  ).toBe(null);
});

test("both previously bound handles can write after eviction without a new generation", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      await lab.create({ scope: "scope" }).clear();
      const a = lab.create({ scope: "scope" });
      const b = lab.create({ scope: "scope" });
      await a.get("a");
      await b.get("b");
      await lab.create({ scope: "scope" }).clear();
      await lab.erase();
      const writes = await Promise.all(
        [a.set("a", "alpha"), b.set("b", "beta")].map((work) =>
          work.then(
            () => true,
            () => false,
          ),
        ),
      );
      return [
        ...writes,
        await a.get("a"),
        await a.get("b"),
        (await lab.raw(lab.generations, "scope")) ?? null,
      ];
    }),
  ).toEqual([true, true, "alpha", "beta", null]);
});

test("an active hung transaction aborts at its own deadline", async ({
  page,
}) => {
  await page.evaluate(async () => {
    await window.storageLab.create({ scope: "scope" }).get("k");
    window.storageLab.keepAlive();
  });
  await page.clock.install();
  await pendingWrite(page);
  await page.clock.runFor(5000);
  await state(page, "rejected");
  expect(
    await page.evaluate(() =>
      window.storageLab
        .raw(window.storageLab.records, ["scope", "k"])
        .then((value) => value ?? null),
    ),
  ).toBe(null);
});

test("a delayed complete confirms the original commit despite a later writer", async ({
  page,
}) => {
  await page.evaluate(async () => {
    await window.storageLab.create({ scope: "scope" }).set("k", "old");
    window.storageLab.holdTerminal("complete");
  });
  await page.clock.install();
  await pendingWrite(page);
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await page.evaluate(() =>
    window.storageLab.create({ scope: "scope" }).set("k", "later"),
  );
  await page.clock.runFor(5000);
  await state(page, "pending");
  await page.evaluate(() => window.storageLab.held.release());
  await state(page, "fulfilled");
});

test("a delayed abort rejects after abort throws at the first deadline", async ({
  page,
}) => {
  await page.evaluate(async () => {
    await window.storageLab.create({ scope: "scope" }).set("k", "old");
    window.storageLab.holdTerminal("abort");
    window.storageLab.abortWrite();
  });
  await page.clock.install();
  await pendingWrite(page);
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await page.clock.runFor(5000);
  await state(page, "pending");
  await page.evaluate(() => window.storageLab.held.release());
  await state(page, "rejected");
});

test("an uncertain transaction without a terminal event rejects at the second bound", async ({
  page,
}) => {
  await page.evaluate(async () => {
    await window.storageLab.create({ scope: "scope" }).get("k");
    window.storageLab.holdTerminal("complete");
  });
  await page.clock.install();
  await pendingWrite(page);
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await page.clock.runFor(5000);
  await state(page, "pending");
  await page.clock.runFor(5000);
  await state(page, "rejected");
  expect(
    await page.evaluate(() =>
      window.storageLab.raw(window.storageLab.records, ["scope", "k"]),
    ),
  ).toBe("written");
});

test("a clearly late deadline is rearmed once and not extended repeatedly", async ({
  page,
}) => {
  await page.evaluate(async () => {
    await window.storageLab.create({ scope: "scope" }).get("k");
    window.storageLab.keepAlive();
  });
  await page.clock.install();
  await page.evaluate(() => {
    Object.defineProperty(performance, "now", { value: () => 0 });
  });
  await pendingWrite(page);
  await page.clock.fastForward(15000);
  await state(page, "pending");
  await page.clock.fastForward(15000);
  await state(page, "rejected");
});

test("a cached connection closed without an event is reopened once", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      lab.captureConnection();
      const port = lab.create({ scope: "scope" });
      await port.set("k", "old");
      lab.connection!.close();
      await port.set("k", "new");
      lab.port = port;
      return port.get("k");
    }),
  ).toBe("new");
  await page.evaluate(() => {
    const lab = window.storageLab;
    lab.connection!.close();
    lab.holdTerminal("open");
    lab.observe(lab.port!.set("k", "must not land"));
  });
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await page.evaluate(async () => {
    const lab = window.storageLab;
    const clearing = lab.port!.clear();
    lab.held.release();
    await clearing;
  });
  await state(page, "rejected");
  expect(
    await page.evaluate(() =>
      window.storageLab.create({ scope: "scope" }).get("k"),
    ),
  ).toBe(null);
});

test("versionchange closes the shared connection so deletion can finish", async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      const port = lab.create({ scope: "scope" });
      await port.set("k", "old");
      let closed = 0;
      const original = IDBDatabase.prototype.close;
      IDBDatabase.prototype.close = function () {
        closed++;
        original.call(this);
      };
      await lab.erase();
      return [closed > 0, await port.get("k")];
    }),
  ).toEqual([true, null]);
});

test("close drops the connection and waits for the transaction's own event", async ({
  page,
}) => {
  await page.evaluate(async () => {
    const lab = window.storageLab;
    lab.captureConnection();
    await lab.create({ scope: "scope" }).set("k", "old");
    lab.holdTerminal("complete");
  });
  await pendingWrite(page);
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await page.evaluate(() => {
    const lab = window.storageLab;
    lab.connection!.close();
    lab.connection!.dispatchEvent(new Event("close"));
    lab.held.release();
  });
  await state(page, "fulfilled");
  expect(await page.evaluate(() => window.storageLab.port!.get("k"))).toBe(
    "written",
  );
});

test("a late native open failure permits a fresh attempt", async ({ page }) => {
  await page.evaluate(async () => {
    const lab = window.storageLab;
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(lab.database, 2);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    lab.holdTerminal("open-error");
  });
  await page.clock.install();
  await pendingWrite(page);
  await expect
    .poll(() => page.evaluate(() => window.storageLab.held.seen))
    .toBe(true);
  await page.clock.runFor(5000);
  await state(page, "rejected");
  expect(
    await page.evaluate(async () => {
      const lab = window.storageLab;
      lab.held.release();
      await lab.erase();
      const port = lab.create({ scope: "scope" });
      await port.set("k", "retry");
      return port.get("k");
    }),
  ).toBe("retry");
});
