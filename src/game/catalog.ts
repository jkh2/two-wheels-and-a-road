export type BikeId = "sport" | "adventure" | "cruiser";
export type CamMode = "first" | "third";

export type BikeSpec = {
  id: BikeId;
  name: string;
  line: string;
  wins: string;
  loses: string;
  accel: number;
  brake: number;
  top: number;
  drag: number;
  turn: number;
  dirt: number;
  lean: number;
  wheelR: number;
  paint: number;
  accent: number;
  /** Chase camera local position: height, distance behind. */
  chase: [number, number];
  /** Eye local position, bike facing +Z. */
  eye: [number, number, number];
};

export const BIKE_ORDER: BikeId[] = ["sport", "adventure", "cruiser"];

export const BIKES: Record<BikeId, BikeSpec> = {
  sport: {
    id: "sport",
    name: "Sport",
    line: "Faired, low, no luggage.",
    wins: "Paved pace and the climb.",
    loses: "Dirt scrubs it. Short range once fuel exists.",
    accel: 14,
    brake: 24,
    top: 58,
    drag: 0.00135,
    turn: 2.15,
    dirt: 0.42,
    lean: 0.42,
    wheelR: 0.31,
    paint: 0xd9d3c6,
    accent: 0xc4a15a,
    chase: [1.48, 3.15],
    eye: [0, 1.16, 0.28],
  },
  adventure: {
    id: "adventure",
    name: "Adventure",
    line: "Upright, screen, cases, block tires.",
    wins: "Shoulders, dirt, and the long tank.",
    loses: "Gives the paved corners to the sport bike.",
    accel: 9.5,
    brake: 18,
    top: 46,
    drag: 0.0017,
    turn: 1.7,
    dirt: 0.84,
    lean: 0.26,
    wheelR: 0.36,
    paint: 0x2c312e,
    accent: 0xb7c0b4,
    chase: [1.78, 3.55],
    eye: [0, 1.56, 0.08],
  },
  cruiser: {
    id: "cruiser",
    name: "Cruiser",
    line: "Bagger. Fairing, hard bags, long gear.",
    wins: "A paved day at a settled cruise.",
    loses: "Slow in the hairpins. The grade costs more.",
    accel: 8,
    brake: 16,
    top: 44,
    drag: 0.00155,
    turn: 1.4,
    dirt: 0.48,
    lean: 0.16,
    wheelR: 0.34,
    paint: 0x161513,
    accent: 0x8d7350,
    chase: [1.58, 3.85],
    eye: [0, 1.3, -0.02],
  },
};

/**
 * Drop a GLB here later. Null keeps the stand-in.
 * Imported rigs need Fork, Wheel_Front, and Wheel_Rear.
 * The loader faces the front wheel toward +Z and sits the tires on y = 0.
 */
export const BIKE_GLB: Record<BikeId, string | null> = {
  sport: null,
  adventure: null,
  cruiser: null,
};
