import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { resolveDesktopBaseDir } from "./DesktopStatePaths.ts";
import { resolveUserDataPath } from "./DesktopUserData.ts";
import { desktopVariantIdentity, parseDesktopVariant } from "./DesktopVariant.ts";

const official = desktopVariantIdentity("official");
const smart = desktopVariantIdentity("smart");

it("parses only the smart variant and defaults to official", () => {
  assert.equal(parseDesktopVariant("smart"), "smart");
  assert.equal(parseDesktopVariant(" Smart "), "smart");
  assert.equal(parseDesktopVariant(""), "official");
  assert.equal(parseDesktopVariant(undefined), "official");
  assert.equal(parseDesktopVariant("other"), "official");
});

it("keeps every contended identity distinct between variants", () => {
  const keys = [
    "baseDirName",
    "appBaseName",
    "appUserModelId",
    "userDataName",
    "devUserDataName",
    "protocolScheme",
    "devProtocolScheme",
  ] as const;
  for (const key of keys) assert.notEqual(official[key], smart[key], key);
  assert.isNull(official.updateChannel);
  assert.equal(smart.updateChannel, "smart");
});

it("resolves separate base directories unless T3CODE_HOME is set", () => {
  const joinPath = (...parts: string[]) => parts.join("/");
  const base = (identity: typeof smart, t3Home = Option.none<string>()) =>
    resolveDesktopBaseDir({
      homeDirectory: "/home/u",
      joinPath,
      t3Home,
      defaultDirName: identity.baseDirName,
    });
  assert.equal(base(official), "/home/u/.t3");
  assert.equal(base(smart), "/home/u/.t3-smart");
  assert.equal(base(smart, Option.some("/custom")), "/custom");
});

it.effect("resolves separate userData directories without legacy migration for smart", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const input = {
      appDataDirectory: "/appdata",
      isDevelopment: false,
      platform: "win32",
    } as const;
    const officialPath = yield* resolveUserDataPath({ ...input, identity: official });
    const smartPath = yield* resolveUserDataPath({ ...input, identity: smart });
    assert.equal(officialPath, path.join("/appdata", "t3code-v2"));
    assert.equal(smartPath, path.join("/appdata", "t3code-smart-v2"));
    const dev = yield* resolveUserDataPath({ ...input, isDevelopment: true, identity: smart });
    assert.equal(dev, path.join("/appdata", "t3code-smart-dev"));
  }).pipe(Effect.provide(NodeServices.layer)),
);
