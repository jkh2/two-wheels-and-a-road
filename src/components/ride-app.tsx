import { useEffect, useRef, useState } from "react";
import { BIKES, BIKE_ORDER, type BikeId, type CamMode } from "@/game/catalog";
import { loadSave, type RideSave } from "@/game/save";
import type { Hud, RideHandle } from "@/game/ride";

const SWATCH: Record<BikeId, string> = {
  sport: "bg-cream",
  adventure: "bg-dust",
  cruiser: "bg-gold",
};

export function RideApp() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mapRef = useRef<HTMLCanvasElement>(null);
  const rideRef = useRef<RideHandle | null>(null);
  const [phase, setPhase] = useState<"loading" | "error" | "ready" | "riding" | "paused">("loading");
  const [error, setError] = useState("");
  const [bike, setBike] = useState<BikeId>("cruiser");
  const [camera, setCamera] = useState<CamMode>("third");
  const [hud, setHud] = useState<Hud | null>(null);
  const [save, setSave] = useState<RideSave | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const map = mapRef.current;
    if (!canvas || !map) return;
    let dead = false;
    const existing = loadSave();
    setSave(existing);
    if (existing?.bike) setBike(existing.bike);
    if (existing?.camera) setCamera(existing.camera);

    void (async () => {
      try {
        const { loadGraph, indexGraph } = await import("@/game/graph");
        const { mountRide } = await import("@/game/ride");
        const graph = await loadGraph();
        if (dead) return;
        const index = indexGraph(graph);
        const handle = await mountRide(canvas, map, index, existing, setHud);
        if (dead) {
          handle.dispose();
          return;
        }
        rideRef.current = handle;
        setPhase("ready");
      } catch (err) {
        if (!dead) {
          setError(err instanceof Error ? err.message : "The road failed to load.");
          setPhase("error");
        }
      }
    })();

    return () => {
      dead = true;
      rideRef.current?.dispose();
      rideRef.current = null;
    };
  }, []);

  const choose = (id: BikeId) => {
    setBike(id);
    void rideRef.current?.setBike(id);
  };

  const toggleCamera = () => {
    const next = camera === "third" ? "first" : "third";
    setCamera(next);
    rideRef.current?.setCamera(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Escape" && (phase === "riding" || phase === "paused")) {
        const next = phase === "riding" ? "paused" : "riding";
        setPhase(next);
        rideRef.current?.setPaused(next === "paused");
        rideRef.current?.setRiding(next === "riding");
      }
      if (e.code === "KeyC" && phase === "riding") {
        setCamera((c) => {
          const next = c === "third" ? "first" : "third";
          rideRef.current?.setCamera(next);
          return next;
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, camera]);

  const speed = Math.round(hud?.speedMph ?? 0);
  const fraction = Math.max(0, Math.min(1, (hud?.speedMph ?? 0) / 130));

  return (
    <main className="relative h-screen w-full overflow-hidden bg-ink text-cream">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      <canvas
        ref={mapRef}
        width={160}
        height={220}
        className={
          phase === "riding" || phase === "paused"
            ? "pointer-events-none absolute bottom-6 left-6 z-10 h-40 w-28 border border-line"
            : "pointer-events-none absolute h-px w-px opacity-0"
        }
      />

      {phase === "loading" ? (
        <p className="absolute top-8 left-8 font-display text-2xl">Laying out US 285…</p>
      ) : null}

      {phase === "error" ? (
        <p className="absolute top-8 left-8 max-w-md font-display text-2xl">{error}</p>
      ) : null}

      {phase === "ready" ? (
        <section className="absolute top-0 left-0 flex h-full w-full max-w-md flex-col justify-between bg-ink/90 p-6 sm:p-8">
          <div>
            <p className="font-sans text-xs tracking-widest text-gold uppercase">San Luis Valley</p>
            <h1 className="mt-2 font-display text-4xl leading-tight text-cream">Two Wheels and a Road</h1>
            <p className="mt-3 font-sans text-base leading-relaxed text-dust">
              US 285, Antonito to La Jara. Real centerline. Stand-in bikes and a stand-in grade, both made to be replaced.
            </p>
            <div className="mt-6 grid gap-2">
              {BIKE_ORDER.map((id) => {
                const spec = BIKES[id];
                const on = bike === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => choose(id)}
                    className={`border px-3 py-3 text-left ${on ? "border-gold" : "border-line"}`}
                  >
                    <span className="flex items-center gap-3">
                      <span className={`inline-block h-3 w-3 ${SWATCH[id]}`} />
                      <span className="font-display text-xl">{spec.name}</span>
                    </span>
                    <span className="mt-1 block font-sans text-sm text-dust">{spec.line}</span>
                    <span className="mt-1 block font-sans text-sm text-cream">{spec.wins}</span>
                    <span className="block font-sans text-sm text-dust">{spec.loses}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <button
              type="button"
              onClick={() => {
                rideRef.current?.setRiding(true);
                setPhase("riding");
              }}
              className="mt-6 h-12 w-full bg-gold font-sans text-lg text-ink"
            >
              Start
            </button>
            {save?.pose ? (
              <button
                type="button"
                className="mt-2 h-11 w-full border border-line font-sans text-cream"
                onClick={() => {
                  rideRef.current?.resetPose();
                  rideRef.current?.setRiding(true);
                  setPhase("riding");
                }}
              >
                From Antonito
              </button>
            ) : null}
            <p className="mt-4 font-sans text-sm leading-relaxed text-dust">
              Desktop. Keyboard and mouse. A 3060-class GPU is the floor. W throttle, S brake, A and D steer, C changes the camera. Drag to look.
            </p>
            <p className="mt-2 font-sans text-xs text-dust">
              Road centerline © OpenStreetMap contributors, via OSRM.
            </p>
          </div>
        </section>
      ) : null}

      {phase === "paused" ? (
        <section className="absolute top-1/2 left-1/2 w-full max-w-sm -translate-x-1/2 -translate-y-1/2 border border-line bg-ink/92 p-6">
          <h2 className="font-display text-3xl">Paused</h2>
          <button
            type="button"
            className="mt-4 h-12 w-full bg-gold font-sans text-lg text-ink"
            onClick={() => {
              rideRef.current?.setPaused(false);
              rideRef.current?.setRiding(true);
              setPhase("riding");
            }}
          >
            Resume
          </button>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {BIKE_ORDER.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => choose(id)}
                className={`h-11 border font-sans ${bike === id ? "border-gold text-gold" : "border-line text-cream"}`}
              >
                {BIKES[id].name}
              </button>
            ))}
          </div>
          <button type="button" className="mt-2 h-11 w-full border border-line font-sans" onClick={toggleCamera}>
            {camera === "third" ? "First person" : "Chase camera"}
          </button>
          <button
            type="button"
            className="mt-2 h-11 w-full border border-line font-sans text-dust"
            onClick={() => rideRef.current?.resetPose()}
          >
            Back to Antonito
          </button>
        </section>
      ) : null}

      {phase === "riding" || phase === "paused" ? (
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute top-6 left-6 max-w-xs">
            <p className="font-display text-3xl leading-none">{hud?.title ?? "US 285"}</p>
            <p className="mt-1 font-sans text-sm text-dust">{hud?.sub}</p>
          </div>
          <div className="absolute right-6 bottom-6 text-right">
            <p className="font-sans text-6xl leading-none tabular-nums">{speed}</p>
            <p className="font-sans text-sm tracking-widest text-dust uppercase">mph</p>
            <div className="mt-2 ml-auto h-1 w-28 overflow-hidden bg-line">
              <div className="h-full w-full origin-left bg-gold" style={{ transform: `scaleX(${fraction})` }} />
            </div>
            <p className="mt-2 font-sans text-sm text-cream tabular-nums">
              {(hud?.miles ?? 0).toFixed(1)} mi
              <span className="text-dust"> · {(hud?.left ?? 0).toFixed(1)} to La Jara</span>
            </p>
            <p className="font-sans text-xs text-dust">
              {BIKES[hud?.bike ?? bike].name} · {camera === "third" ? "chase" : "cockpit"}
            </p>
          </div>
          {hud?.toast ? (
            <p className="absolute top-20 left-1/2 -translate-x-1/2 font-display text-4xl">{hud.toast}</p>
          ) : null}
          <button
            type="button"
            className="pointer-events-auto absolute top-6 right-6 h-11 border border-line bg-ink/80 px-4 font-sans text-cream"
            onClick={() => {
              setPhase("paused");
              rideRef.current?.setPaused(true);
              rideRef.current?.setRiding(false);
            }}
          >
            Pause
          </button>
        </div>
      ) : null}
    </main>
  );
}
