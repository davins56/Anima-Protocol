/**
 * Customizer: stylised (procedural) or realistic body, and "Match profile
 * photo" for the realistic one. Photo matching runs on this device; only the
 * photo URL and its face landmarks (~4 KB) are saved with the vessel.
 */
import { useState } from "react";
import { HUMAN_BODIES, parseVesselConfig, type VesselConfig } from "@/lib/vessel/vesselConfig";
import { isPhotoHeadUrl } from "@/lib/vessel/photoHead";

type BodyChoice = "stylised" | (typeof HUMAN_BODIES)[number];
const CHOICES: { key: BodyChoice; label: string }[] = [
  { key: "stylised", label: "Stylised" },
  { key: "female", label: "Realistic · female" },
  { key: "male", label: "Realistic · male" },
];

type Props = {
  value: VesselConfig;
  onChange: (v: VesselConfig) => void;
  /** The companion's profile photo (avatar_url), if any. */
  photoUrl?: string | null;
  name?: string;
};

export function bodyChoiceOf(v: VesselConfig): BodyChoice | "uploaded" {
  if (v.model.kind === "human") return v.model.body ?? "female";
  if (v.model.kind === "procedural" || !v.model.url) return "stylised";
  return "uploaded";
}

export function withBodyChoice(v: VesselConfig, choice: BodyChoice): VesselConfig {
  return parseVesselConfig({ ...v, model: choice === "stylised" ? { kind: "procedural" } : { kind: "human", body: choice } });
}

export default function RealisticBodySection({ value: v, onChange, photoUrl, name }: Props) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const choice = bodyChoiceOf(v);
  const realistic = v.model.kind === "human";
  const usable = Boolean(photoUrl && isPhotoHeadUrl(photoUrl));

  const match = async () => {
    if (!photoUrl) return;
    setBusy(true);
    setStatus({ text: "Reading the face in the profile photo…" });
    try {
      const { matchProfilePhoto } = await import("@/lib/vessel/human/photoMatch");
      const m = await matchProfilePhoto(photoUrl);
      onChange(parseVesselConfig({ ...v, photo: m.ref }));
      setStatus({ text: ["Matched. Save to keep it.", ...m.warnings].join(" ") });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "Photo match failed.", error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {CHOICES.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => onChange(withBodyChoice(v, c.key))}
            className={`px-2.5 py-1.5 min-h-[36px] border font-mono text-[11px] ${choice === c.key ? "border-primary bg-primary/15 text-primary" : "border-border text-muted-foreground"}`}
          >
            {c.label}
          </button>
        ))}
      </div>
      {choice === "uploaded" && (
        <p className="font-mono text-[10px] text-muted-foreground">An uploaded model is in use. Choosing a body here replaces it in this vessel.</p>
      )}
      {realistic && (
        <div className="space-y-2 border border-border p-2">
          {v.photo ? (
            <div className="flex items-center gap-2">
              <img src={v.photo.photo} alt="" className="w-10 h-10 object-cover border border-border" />
              <p className="font-mono text-[11px] text-primary flex-1">Face matched to the profile photo</p>
              <button
                type="button"
                onClick={() => {
                  onChange(parseVesselConfig({ ...v, photo: undefined }));
                  setStatus(null);
                }}
                className="border border-border px-2 py-1 font-mono text-[10px] text-muted-foreground"
              >
                Remove
              </button>
            </div>
          ) : null}
          <button
            type="button"
            disabled={!usable || busy}
            onClick={match}
            className="w-full min-h-[40px] border border-primary/60 font-mono text-[11px] text-primary disabled:opacity-40"
          >
            {busy ? "Matching…" : v.photo ? "Match again" : `Match ${name ? `${name}'s` : "the"} profile photo`}
          </button>
          {!usable && <p className="font-mono text-[10px] text-muted-foreground">Add a profile photo to this companion to match their face.</p>}
          <p className="font-mono text-[10px] text-muted-foreground">
            Works best with a front-facing photo and a relaxed or closed-mouth expression. Face matching runs on this device; only the face points are added to the vessel.
          </p>
          {status && <p className={`font-mono text-[10px] ${status.error ? "text-destructive" : "text-muted-foreground"}`}>{status.text}</p>}
        </div>
      )}
    </div>
  );
}
