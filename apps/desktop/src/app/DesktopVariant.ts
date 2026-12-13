declare const __T3CODE_APP_VARIANT__: string | undefined;

export type DesktopAppVariant = "official" | "smart";

export interface DesktopVariantIdentity {
  readonly variant: DesktopAppVariant;
  readonly baseDirName: string;
  readonly appBaseName: string;
  readonly appUserModelId: string;
  readonly userDataName: string;
  readonly devUserDataName: string;
  readonly legacyUserDataNames: boolean;
  readonly protocolScheme: string;
  readonly devProtocolScheme: string;
  readonly updateChannel: string | null;
}

// Every value that two installed copies could contend over must differ between variants.
const IDENTITIES: Record<DesktopAppVariant, DesktopVariantIdentity> = {
  official: {
    variant: "official",
    baseDirName: ".t3",
    appBaseName: "T3 Code",
    appUserModelId: "com.t3tools.t3code",
    userDataName: "t3code-v2",
    devUserDataName: "t3code-dev",
    legacyUserDataNames: true,
    protocolScheme: "t3code",
    devProtocolScheme: "t3code-dev",
    updateChannel: null,
  },
  smart: {
    variant: "smart",
    baseDirName: ".t3-smart",
    appBaseName: "T3 Code Smart",
    appUserModelId: "com.t3tools.t3code.smart",
    userDataName: "t3code-smart-v2",
    devUserDataName: "t3code-smart-dev",
    legacyUserDataNames: false,
    protocolScheme: "t3code-smart",
    devProtocolScheme: "t3code-smart-dev",
    updateChannel: "smart",
  },
};

export function parseDesktopVariant(raw: string | undefined | null): DesktopAppVariant {
  return raw?.trim().toLowerCase() === "smart" ? "smart" : "official";
}

export function desktopVariantIdentity(variant: DesktopAppVariant): DesktopVariantIdentity {
  return IDENTITIES[variant];
}

const bakedVariant = typeof __T3CODE_APP_VARIANT__ === "undefined" ? "" : __T3CODE_APP_VARIANT__;

const activeDesktopVariant: DesktopAppVariant = parseDesktopVariant(
  bakedVariant || process.env.T3CODE_APP_VARIANT,
);

export const activeDesktopIdentity: DesktopVariantIdentity = IDENTITIES[activeDesktopVariant];
