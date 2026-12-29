// Ball flight from launch numbers: drag + Magnus lift, integrated in small steps.
// Axes: x = downrange, y = up, z = right (for a right-handed golfer's target line).
// Inputs follow PiTrac: speed mph, angles in degrees (side + = right),
// back/side spin rpm (side + = curves right).

export interface Launch {
  speed: number; // ball speed, mph
  launch: number; // vertical launch angle, deg
  side: number; // horizontal launch angle, deg (+ right)
  backSpin: number; // rpm
  sideSpin: number; // rpm (+ curves right)
}

export interface FlightPoint { x: number; y: number; z: number } // yards

export interface Flight {
  points: FlightPoint[]; // in the air, ends at landing
  carry: number; // yards along the ground to landing
  total: number; // carry + estimated roll
  offline: number; // yards right (+) / left (-) at rest
  apex: number; // max height, feet
  landAngle: number; // deg below horizontal at landing
  hang: number; // seconds in the air
  curve: number; // yards the ball bent from its start line at landing (+ right)
}

const MPH = 0.44704;
const YD = 1.09361;
const MASS = 0.04593; // kg
const RADIUS = 0.021335; // m
const AREA = Math.PI * RADIUS * RADIUS;
const RHO = 1.2; // kg/m^3, near sea level
const G = 9.81;
const SPIN_DECAY = 25; // s, spin time constant

function coefficients(v: number, omega: number): { cd: number; cl: number } {
  const s = (RADIUS * omega) / Math.max(v, 1); // spin factor
  const cl = 0.42 * (1 - Math.exp(-s / 0.2));
  const cd = 0.22 + 0.25 * s;
  return { cd, cl };
}

export function simulate(l: Launch): Flight {
  const v0 = l.speed * MPH;
  const la = (l.launch * Math.PI) / 180;
  const sa = (l.side * Math.PI) / 180;
  let vx = v0 * Math.cos(la) * Math.cos(sa);
  let vy = v0 * Math.sin(la);
  let vz = v0 * Math.cos(la) * Math.sin(sa);
  let x = 0, y = 0, z = 0, t = 0, apex = 0;
  // Spin vector: back spin about +z gives lift; side spin about -y curves right.
  const rpm = (r: number) => (r * 2 * Math.PI) / 60;
  const w0x = 0, w0y = -rpm(l.sideSpin), w0z = rpm(l.backSpin);
  const dt = 0.005;
  const points: FlightPoint[] = [{ x: 0, y: 0, z: 0 }];
  let step = 0;
  while (t < 15) {
    const decay = Math.exp(-t / SPIN_DECAY);
    const wx = w0x * decay, wy = w0y * decay, wz = w0z * decay;
    const omega = Math.hypot(wx, wy, wz);
    const v = Math.hypot(vx, vy, vz);
    const { cd, cl } = coefficients(v, omega);
    const k = (0.5 * RHO * AREA) / MASS;
    // Drag opposes velocity.
    let ax = -k * cd * v * vx;
    let ay = -k * cd * v * vy - G;
    let az = -k * cd * v * vz;
    // Lift along (w x v), scaled to cl * v^2.
    if (omega > 0) {
      const cx = wy * vz - wz * vy;
      const cy = wz * vx - wx * vz;
      const cz = wx * vy - wy * vx;
      const cn = Math.hypot(cx, cy, cz) || 1;
      const f = (k * cl * v * v) / cn;
      ax += f * cx; ay += f * cy; az += f * cz;
    }
    const px = x, py = y, pz = z;
    vx += ax * dt; vy += ay * dt; vz += az * dt;
    x += vx * dt; y += vy * dt; z += vz * dt;
    t += dt;
    if (y > apex) apex = y;
    if (y < 0) {
      // Land: interpolate back to y = 0.
      const f = py / (py - y);
      x = px + (x - px) * f;
      z = pz + (z - pz) * f;
      y = 0;
      points.push({ x: x * YD, y: 0, z: z * YD });
      break;
    }
    if (++step % 4 === 0) points.push({ x: x * YD, y: y * YD, z: z * YD });
  }
  const landAngle = (Math.atan2(-vy, Math.hypot(vx, vz)) * 180) / Math.PI;
  const carry = Math.hypot(x, z) * YD;
  // Roll estimate: shallow, fast landings run out; steep ones stop.
  const landSpeed = Math.hypot(vx, vy, vz) / MPH;
  const rollFrac = Math.max(0, (50 - landAngle) / 50) * Math.min(1, landSpeed / 60) * 0.18;
  const roll = carry * rollFrac;
  const dirX = vx, dirZ = vz;
  const dn = Math.hypot(dirX, dirZ) || 1;
  const restX = x * YD + (roll * dirX) / dn;
  const restZ = z * YD + (roll * dirZ) / dn;
  const startLine = Math.tan(sa) * x * YD;
  return {
    points,
    carry,
    total: Math.hypot(restX, restZ),
    offline: restZ,
    apex: apex * YD * 3,
    landAngle,
    hang: t,
    curve: z * YD - startLine,
  };
}
