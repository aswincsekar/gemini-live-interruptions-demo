/** Mock load board. All loads, rates, and brokers are fictional demo data. */

export interface Load {
  id: string;
  origin: string;
  destination: string;
  distance_km: number;
  rate_inr: number;
  truck: string;
  cargo: string;
  weight_tonnes: number;
  pickup: string;
  broker: string;
}

export const LOADS: readonly Load[] = [
  {
    id: "IDR-MUM-101",
    origin: "Indore",
    destination: "Mumbai",
    distance_km: 585,
    rate_inr: 41000,
    truck: "32 ft container",
    cargo: "packaged food",
    weight_tonnes: 18,
    pickup: "tomorrow, 6 AM, Pithampur",
    broker: "Malwa Freight (demo)",
  },
  {
    id: "IDR-DEL-204",
    origin: "Indore",
    destination: "Delhi",
    distance_km: 815,
    rate_inr: 58500,
    truck: "open trailer",
    cargo: "steel coils",
    weight_tonnes: 22,
    pickup: "today, 9 PM, Dewas Naka",
    broker: "Narmada Logistics (demo)",
  },
  {
    id: "IDR-AMD-317",
    origin: "Indore",
    destination: "Ahmedabad",
    distance_km: 390,
    rate_inr: 27000,
    truck: "20 ft closed body",
    cargo: "medicine cartons",
    weight_tonnes: 9,
    pickup: "tomorrow, 11 AM, Sanwer Road",
    broker: "Rajwada Carriers (demo)",
  },
  {
    id: "IDR-NAG-422",
    origin: "Indore",
    destination: "Nagpur",
    distance_km: 440,
    rate_inr: 30500,
    truck: "32 ft container",
    cargo: "auto parts",
    weight_tonnes: 14,
    pickup: "tomorrow, 4 PM, Pithampur",
    broker: "Malwa Freight (demo)",
  },
  {
    id: "BPL-MUM-510",
    origin: "Bhopal",
    destination: "Mumbai",
    distance_km: 775,
    rate_inr: 52000,
    truck: "32 ft container",
    cargo: "textiles",
    weight_tonnes: 16,
    pickup: "tomorrow, 8 AM, Mandideep",
    broker: "Narmada Logistics (demo)",
  },
];

function matches(value: string, query: unknown): boolean {
  if (typeof query !== "string" || query.trim() === "") {
    return true;
  }
  return value.toLowerCase().includes(query.trim().toLowerCase());
}

/** Finds loads by origin and destination. An empty filter matches all loads. */
export function findLoads(args: { origin?: unknown; destination?: unknown }): Load[] {
  return LOADS.filter((load) => matches(load.origin, args.origin) && matches(load.destination, args.destination)).sort(
    (a, b) => b.rate_inr - a.rate_inr,
  );
}

/** The origin cities that have loads, in the order of the board. */
export function availableOrigins(): string[] {
  return [...new Set(LOADS.map((load) => load.origin))];
}

/**
 * The find_loads tool result. With no match, it lists the cities that have loads,
 * so the model can steer the driver there instead of a dead end.
 */
export function findLoadsResult(args: { origin?: unknown; destination?: unknown }): {
  loads: Load[];
  note?: string;
  cities_with_loads?: string[];
} {
  const loads = findLoads(args);
  if (loads.length > 0) return { loads };
  return {
    loads,
    note: "No loads match. This demo load board has loads only from the cities in cities_with_loads.",
    cities_with_loads: availableOrigins(),
  };
}

export function getLoad(id: string): Load | undefined {
  const wanted = id.trim().toUpperCase();
  return LOADS.find((load) => load.id === wanted);
}
