"""Run the concrete scenarios of simulationAPI (O3/O4) in CARLA and record what happens up to the contact.

Input : one OpenDRIVE road (.xodr) and one OpenSCENARIO 1.1 file (.xosc), or the NN.zip that holds both,
        or a folder of such zips (simulationAPI/output/web/cases).
Output: per scenario a folder with
        trajectories.csv   every actor's pose and speed from CARLA, each frame, next to the planned pose
        events.json        first contact, collision sensor events, tracking errors, run settings
        cam_<NAME>.mp4     six ego cameras (front, front-left, front-right, back, back-left, back-right)
        cameras.mp4        the six in one 3x2 picture
        satellite.mp4      a top-down camera over the scenario with the planned paths and the driven tracks

How the scenario is driven: every actor is under CARLA physics from the first frame. Vehicles are driven by a
trajectory follower through throttle, brake and steering (pure pursuit on the planned path; planned acceleration
plus a PI speed loop whose reference also closes the gap to the planned position along the path, so the actor
stays on schedule and the planned contact still happens). Pedestrians are steered the same way through
WalkerControl. The run ends 1 s after the first contact; from the contact on the controls are released.

Only the subset of OpenSCENARIO written by simulationAPI/openscenario.py is read: TeleportAction, SpeedAction
(step or linear over time, triggered by simulation time), FollowTrajectoryAction with a polyline, the
EnvironmentAction and the stop trigger.

Examples (repository root):
    .venv\\Scripts\\python.exe CarlaSimulation\\run_carla.py --xodr road.xodr --xosc scenario.xosc
    .venv\\Scripts\\python.exe CarlaSimulation\\run_carla.py --zip simulationAPI\\output\\web\\cases\\<...>\\01.zip
    .venv\\Scripts\\python.exe CarlaSimulation\\run_carla.py --cases simulationAPI\\output\\web\\cases --random 1
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import queue
import random
import shutil
import subprocess
import sys
import traceback
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from xml.etree import ElementTree as ET

import carla
import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
OUTPUT = HERE / "output"
PLAN_DT = 0.001     # step of the speed integration [s]
AFTER_S = 1.0       # simulated time after the first contact [s]
LATE_S = 2.0        # give up this long after the planned contact if nothing has touched [s]
SETTLE_TICKS = 20   # frames before the clock starts, for the actors to settle on the road

# camera name, yaw from the vehicle's heading [deg] (CARLA: positive = to the right), horizontal field of view [deg]
EGO_CAMERAS = [("FRONT_LEFT", -55, 70), ("FRONT", 0, 70), ("FRONT_RIGHT", 55, 70),
               ("BACK_LEFT", -110, 70), ("BACK", 180, 110), ("BACK_RIGHT", 110, 70)]
# OpenSCENARIO category -> CARLA base_type of the blueprints that may stand in for it
BASE_TYPES = {"car": ["car"], "van": ["van", "truck"], "truck": ["truck", "bus"], "bus": ["bus", "truck"],
              "bicycle": ["bicycle"], "motorbike": ["motorcycle"]}
# emergency vehicles would mislead a viewer; the patrol steers its rear wheels too, which the follower does not model
SKIP_BLUEPRINTS = ("dodgecop", "ambulance", "firetruck", "nissan.patrol")
OBSTACLE_MARGIN_M = 0.2   # the street barrier's collision mesh reaches about this far beyond its bounding box


# ============================================================================== scenario file
@dataclass
class Actor:
    name: str
    kind: str                      # vehicle | pedestrian | obstacle
    category: str
    length: float
    width: float
    height: float
    path: np.ndarray               # polyline in OpenDRIVE coordinates, N x 2
    heading0: float
    speed_events: list = field(default_factory=list)   # (start time, shape, duration, target speed)

    def prepare(self, t_end: float, v0: float):
        """Integrate the speed actions into tables of distance, speed and acceleration over time."""
        self.t = np.arange(0.0, t_end + 1.0, PLAN_DT)
        v = np.full_like(self.t, v0)
        for t0, shape, dur, target in sorted(self.speed_events):
            k = np.searchsorted(self.t, t0 - 1e-9)
            start = v[k - 1] if k else v0
            if shape == "step" or dur <= 0:
                v[k:] = target
            else:
                v[k:] = start + (target - start) * np.clip((self.t[k:] - t0) / dur, 0.0, 1.0)
        self.v, self.a = v, np.gradient(v, PLAN_DT)
        self.s = np.concatenate([[0.0], np.cumsum((v[1:] + v[:-1]) / 2 * PLAN_DT)])
        keep = np.r_[True, np.hypot(*np.diff(self.path, axis=0).T) > 1e-6]       # drop repeated vertices
        self.path = self.path[keep]
        seg = np.diff(self.path, axis=0)
        self.seg_len = np.hypot(seg[:, 0], seg[:, 1])
        self.cum = np.concatenate([[0.0], np.cumsum(self.seg_len)])

    def at(self, t: float) -> tuple[float, float, float]:
        """Planned distance along the path, speed and acceleration at time t."""
        return (float(np.interp(t, self.t, self.s)), float(np.interp(t, self.t, self.v)),
                float(np.interp(t, self.t, self.a)))

    def point(self, s: float) -> tuple[float, float, float]:
        """x, y and heading on the path at distance s; beyond the last vertex the last segment continues."""
        i = min(max(int(np.searchsorted(self.cum, s, side="right")) - 1, 0), len(self.seg_len) - 1)
        a, u = self.path[i], (self.path[i + 1] - self.path[i]) / self.seg_len[i]
        p = a + u * (s - self.cum[i])
        return float(p[0]), float(p[1]), math.atan2(u[1], u[0])

    def pose(self, t: float) -> tuple[float, float, float, float]:
        """Planned centre x, y, heading (OpenDRIVE frame) and speed at time t."""
        if self.kind == "obstacle":
            return self.path[0][0], self.path[0][1], self.heading0, 0.0
        s, v, _ = self.at(t)
        return (*self.point(s), v)

    def project(self, x: float, y: float, hint: int) -> tuple[float, int]:
        """Distance along the path of the point closest to (x, y), searching forward from segment `hint`."""
        lo, hi = max(hint - 3, 0), min(hint + 60, len(self.seg_len))
        a, b = self.path[lo:hi], self.path[lo + 1:hi + 1]
        d = b - a
        f = np.clip(((x - a[:, 0]) * d[:, 0] + (y - a[:, 1]) * d[:, 1]) / self.seg_len[lo:hi] ** 2, 0.0, 1.0)
        if hi == len(self.seg_len):                        # past the end: keep going along the last segment
            f[-1] = max(f[-1], ((x - a[-1, 0]) * d[-1, 0] + (y - a[-1, 1]) * d[-1, 1]) / self.seg_len[-1] ** 2)
        dist = np.hypot(a[:, 0] + f * d[:, 0] - x, a[:, 1] + f * d[:, 1] - y)
        k = int(np.argmin(dist))
        return float(self.cum[lo + k] + f[k] * self.seg_len[lo + k]), lo + k


class Scenario:
    """The parts of a simulationAPI OpenSCENARIO file that the run needs."""

    def __init__(self, xosc: str, xodr: str, name: str):
        self.name, self.xodr = name, xodr
        root = ET.fromstring(xosc)
        if root.find("ParameterDeclarations") is not None and "$" in xosc:
            raise ValueError("parameterised template: run a concrete scenario (NN.xosc), not template.xosc")
        self.actors: dict[str, Actor] = {}
        for so in root.find("Entities"):
            obj = so[0]
            dim = obj.find("BoundingBox/Dimensions")
            kind = {"Vehicle": "vehicle", "Pedestrian": "pedestrian", "MiscObject": "obstacle"}[obj.tag]
            cat = obj.get("vehicleCategory") or obj.get("pedestrianCategory") or obj.get("miscObjectCategory")
            self.actors[so.get("name")] = Actor(so.get("name"), kind, cat, float(dim.get("length")),
                                                float(dim.get("width")), float(dim.get("height")), None, 0.0)
        v0 = {}
        for priv in root.iter("Private"):
            a = self.actors[priv.get("entityRef")]
            wp = priv.find(".//TeleportAction/Position/WorldPosition")
            a.heading0 = float(wp.get("h", 0))
            p0 = np.array([float(wp.get("x")), float(wp.get("y"))])
            a.path = np.array([p0, p0 + 1000 * np.array([math.cos(a.heading0), math.sin(a.heading0)])])
            sp = priv.find(".//AbsoluteTargetSpeed")
            v0[a.name] = float(sp.get("value")) if sp is not None else 0.0
        for mg in root.iter("ManeuverGroup"):
            a = self.actors[mg.find("Actors/EntityRef").get("entityRef")]
            for ev in mg.iter("Event"):
                cond = ev.find(".//StartTrigger//Condition")
                t0 = float(cond.find(".//SimulationTimeCondition").get("value")) + float(cond.get("delay", 0))
                poly = ev.find(".//FollowTrajectoryAction//Polyline")
                if poly is not None:
                    a.path = np.array([[float(w.get("x")), float(w.get("y"))] for w in poly.iter("WorldPosition")])
                sa = ev.find(".//SpeedAction")
                if sa is not None:
                    d = sa.find("SpeedActionDynamics")
                    a.speed_events.append((t0, d.get("dynamicsShape"), float(d.get("value")),
                                           float(sa.find(".//AbsoluteTargetSpeed").get("value"))))
        ends = [float(c.get("value")) for c in root.iterfind("Storyboard/StopTrigger//SimulationTimeCondition")]
        horizon = max(ends) if ends else 60.0
        self.env = self._environment(root)
        for a in self.actors.values():
            a.prepare(horizon + LATE_S, v0.get(a.name, 0.0))
        self.t_contact = next((k * 0.01 for k in range(int(horizon * 100) + 1) if plan_contacts(self, k * 0.01)), None)
        self.t_max = (self.t_contact if self.t_contact is not None else horizon) + LATE_S

    @staticmethod
    def _environment(root) -> dict:
        env = {"weather": "clear", "cloud": "free", "visual_range": 1e5, "precip": "dry", "precip_mmh": 0.0,
               "sun_elev_deg": 45.0, "sun_azim_deg": 0.0, "road_surface": "dry"}
        e = root.find(".//EnvironmentAction/Environment")
        if e is None:
            return env
        env["weather"] = e.get("name")
        w = e.find("Weather")
        env["cloud"] = w.get("cloudState", "free")
        sun, fog, pr = w.find("Sun"), w.find("Fog"), w.find("Precipitation")
        if sun is not None:
            env["sun_elev_deg"] = math.degrees(float(sun.get("elevation")))
            env["sun_azim_deg"] = math.degrees(float(sun.get("azimuth")))
        if fog is not None:
            env["visual_range"] = float(fog.get("visualRange"))
        if pr is not None:
            env["precip"] = pr.get("precipitationType")
            env["precip_mmh"] = float(pr.get("precipitationIntensity", 0))
        prop = e.find(".//RoadCondition//Property[@name='road_surface']")
        if prop is not None:
            env["road_surface"] = prop.get("value")
        return env


# ============================================================================== geometry
def box_corners(x, y, h, length, width) -> np.ndarray:
    c, s = math.cos(h), math.sin(h)
    pts = np.array([[length / 2, width / 2], [length / 2, -width / 2], [-length / 2, -width / 2], [-length / 2, width / 2]])
    return pts @ np.array([[c, s], [-s, c]]) + [x, y]


def boxes_overlap(p: np.ndarray, q: np.ndarray) -> bool:
    """Separating axis test for two convex quadrilaterals."""
    for poly in (p, q):
        for i in range(4):
            e = poly[(i + 1) % 4] - poly[i]
            n = np.array([-e[1], e[0]])
            a, b = p @ n, q @ n
            if a.max() < b.min() or b.max() < a.min():
                return False
    return True


def overlapping(boxes: dict) -> list[tuple[str, str]]:
    names = list(boxes)
    return [(p, q) for i, p in enumerate(names) for q in names[i + 1:] if boxes_overlap(boxes[p], boxes[q])]


def plan_contacts(sc: Scenario, t: float) -> list[tuple[str, str]]:
    """Pairs whose planned boxes (sizes from the scenario file) overlap at time t."""
    return overlapping({n: box_corners(*a.pose(t)[:3], a.length, a.width) for n, a in sc.actors.items()})


def box_centre(tr: carla.Transform, bb: carla.BoundingBox) -> carla.Location:
    """World position of a bounding box centre. Transform.transform changes its argument, so pass a copy."""
    return tr.transform(carla.Location(bb.location.x, bb.location.y, bb.location.z))


def to_carla(x, y, h_rad, z=0.0) -> carla.Transform:
    """OpenDRIVE (right-handed, y left) -> CARLA (left-handed, y right)."""
    return carla.Transform(carla.Location(x=x, y=-y, z=z), carla.Rotation(yaw=-math.degrees(h_rad)))


def wrap(a: float) -> float:
    return (a + math.pi) % (2 * math.pi) - math.pi


# ============================================================================== trajectory followers
class VehicleFollower:
    """Drives a CARLA vehicle along a planned path and speed profile with throttle, brake and steering."""
    K_S = 1.0           # along-path position error -> speed reference [1/s]
    K_V = 2.0           # speed error -> acceleration [1/s]
    K_I = 0.5           # integral of the speed error -> acceleration [1/s^2], takes up drag and slope
    A_THROTTLE = 4.0    # acceleration of full throttle, only a scale for the command [m/s^2]
    A_BRAKE = 8.0       # deceleration of full brake [m/s^2]

    def __init__(self, plan: Actor, actor: carla.Vehicle, bb: carla.BoundingBox, dt: float):
        self.plan, self.actor, self.bb, self.dt = plan, actor, bb, dt
        pc = actor.get_physics_control()
        front = pc.wheels[:2]
        rear = pc.wheels[2:]
        fx = np.mean([[w.position.x, w.position.y] for w in front], axis=0)   # world coordinates [m]
        rx = np.mean([[w.position.x, w.position.y] for w in rear], axis=0)
        self.wheelbase = float(np.hypot(*(fx - rx)))
        self.max_steer = math.radians(max(w.max_steer_angle for w in front))
        # the wheel angle of full steer shrinks with speed [km/h]
        self.curve = np.array([[p.x, p.y] for p in pc.steering_curve]) if pc.steering_curve else np.array([[0.0, 1.0]])
        self.hint, self.integral = 0, 0.0
        self.last = (0.0, 0.0, 0.0)     # throttle, brake, steer

    def state(self) -> tuple[float, float, float, float]:
        tr, vel = self.actor.get_transform(), self.actor.get_velocity()
        c = box_centre(tr, self.bb)
        return c.x, -c.y, -math.radians(tr.rotation.yaw), math.hypot(vel.x, vel.y)

    def step(self, t: float):
        """Control for the step from t to t + dt."""
        x, y, h, v = self.state()
        s, self.hint = self.plan.project(x, y, self.hint)
        s_ref = self.plan.at(t)[0]                              # where the actor should be now
        _, v_plan, a_plan = self.plan.at(t + self.dt / 2)       # what it should do during the step
        if v_plan < 0.05 and s_ref - s < 0.3:                   # planned to stand still: hold it
            self.actor.apply_control(carla.VehicleControl(throttle=0.0, brake=1.0, hand_brake=True))
            self.last = (0.0, 1.0, 0.0)
            return
        v_ref = max(0.0, v_plan + self.K_S * (s_ref - s))
        err = v_ref - v
        self.integral = float(np.clip(self.integral + err * self.dt, -4.0, 4.0))
        acc = a_plan + self.K_V * err + self.K_I * self.integral
        throttle = float(np.clip(acc / self.A_THROTTLE, 0.0, 1.0))
        brake = float(np.clip(-acc / self.A_BRAKE, 0.0, 1.0))
        ld = float(np.clip(2.0 + 0.6 * v, 3.0, 25.0))           # pure pursuit look-ahead [m]
        tx, ty, _ = self.plan.point(s + ld)
        alpha = wrap(math.atan2(ty - y, tx - x) - h)
        delta = math.atan(2 * self.wheelbase * math.sin(alpha) / ld)
        full = self.max_steer * float(np.interp(v * 3.6, self.curve[:, 0], self.curve[:, 1]))
        steer = float(np.clip(-delta / full, -1.0, 1.0))                  # CARLA: positive steer turns right
        self.actor.apply_control(carla.VehicleControl(throttle=throttle, steer=steer, brake=brake))
        self.last = (throttle, brake, steer)

    def release(self):
        self.actor.apply_control(carla.VehicleControl(throttle=0.0, steer=0.0, brake=0.0))
        self.last = (0.0, 0.0, 0.0)


class WalkerFollower:
    """Walks a CARLA pedestrian along a planned path and speed profile."""
    K_S = 1.0

    def __init__(self, plan: Actor, actor: carla.Walker, bb: carla.BoundingBox, dt: float):
        self.plan, self.actor, self.bb, self.dt = plan, actor, bb, dt
        self.hint = 0
        self.last = (0.0, 0.0, 0.0)

    def step(self, t: float):
        loc = self.actor.get_location()
        x, y = loc.x, -loc.y
        s, self.hint = self.plan.project(x, y, self.hint)
        s_ref = self.plan.at(t)[0]
        v_plan = self.plan.at(t + self.dt / 2)[1]
        v_ref = float(np.clip(v_plan + self.K_S * (s_ref - s), 0.0, 8.0))
        tx, ty, _ = self.plan.point(s + max(0.6, 0.6 * v_ref))
        d = math.hypot(tx - x, ty - y)
        self.actor.apply_control(carla.WalkerControl(
            direction=carla.Vector3D((tx - x) / d, -(ty - y) / d, 0.0), speed=v_ref))

    def release(self):
        self.actor.apply_control(carla.WalkerControl(speed=0.0))


def apply_friction_by_weather(actor: carla.Vehicle, env: dict) -> float:
    """Scale each wheel's friction multiplier for the scenario road conditions."""
    physics = actor.get_physics_control()
    wheels = physics.wheels

    road_surface = str(env.get("road_surface", "dry")).strip().lower()
    precip_mmh = max(0.0, float(env.get("precip_mmh", 0.0)))

    if precip_mmh >= 25.0 or road_surface == "snow":
        factor = 0.55
    elif precip_mmh >= 4.0 or road_surface == "wet":
        factor = 0.75
    else:
        factor = 1.0

    for wheel in wheels:
        wheel.tire_friction *= factor

    physics.wheels = wheels
    actor.apply_physics_control(physics)
    return factor


# ============================================================================== CARLA run
class CarlaRun:
    """One CARLA session: builds the world, plays scenarios, writes the recordings."""

    def __init__(self, host: str, port: int, fps: int, cam_size: tuple[int, int], sat_size: tuple[int, int], seed: int):
        self.client = carla.Client(host, port)
        self.client.set_timeout(120.0)
        self.fps, self.dt = fps, 1.0 / fps
        self.cam_w, self.cam_h = cam_size
        self.sat_size = sat_size
        self.rng = random.Random(seed)
        self.world = self.client.get_world()
        self.original_settings = self.world.get_settings()
        self.loaded_xodr = None
        self.extents: dict[str, carla.Vector3D] = {}

    # ---------------------------------------------------------------- world
    def load_road(self, xodr: str):
        if xodr == self.loaded_xodr:
            return
        params = carla.OpendriveGenerationParameters(vertex_distance=1.0, max_road_length=500.0, wall_height=0.0,
                                                     additional_width=0.6, smooth_junctions=True,
                                                     enable_mesh_visibility=True)
        self.world = self.client.generate_opendrive_world(xodr, params, reset_settings=False)
        self.loaded_xodr = xodr

    def set_sync(self, on: bool):
        if on:
            s = self.world.get_settings()
            s.synchronous_mode, s.fixed_delta_seconds = True, self.dt
            self.world.apply_settings(s)
        else:
            self.world.apply_settings(self.original_settings)

    def set_weather(self, env: dict):
        """Apply visual weather settings, tolerating optional API fields."""
        w = self.world.get_weather()

        w.sun_altitude_angle = float(env.get("sun_elev_deg", 45.0))
        w.sun_azimuth_angle = float(env.get("sun_azim_deg", 0.0))

        cloud = str(env.get("cloud", "free")).lower()
        w.cloudiness = {"free": 5.0, "cloudy": 60.0,
                        "overcast": 90.0, "rainy": 85.0}.get(cloud, 30.0)

        precip_type = str(env.get("precip", "dry")).lower()
        precip_mmh = max(0.0, float(env.get("precip_mmh", 0.0)))
        rain = precip_mmh if precip_type == "rain" else 0.0
        w.precipitation = float(min(100.0, rain * 10.0))

        visual_range = max(0.0, float(env.get("visual_range", 100000.0)))
        w.fog_density = float(np.clip(100.0 * (1.0 - visual_range / 2000.0), 0.0, 100.0))
        w.fog_distance = 0.0

        # Keep these disabled as in the original script; tire friction is handled separately.
        w.wetness = 0.0
        w.precipitation_deposits = 0.0

        # Rainy weather: 40..60; dry/clear weather: 10.
        if rain > 0.0:
            wind = 40.0 + 20.0 * float(np.clip((rain - 4.0) / 21.0, 0.0, 1.0))
        else:
            wind = 10.0

        optional_fields = {"wind_intensity": wind}
        if visual_range < 2000.0:
            if visual_range < 500.0:
                fog_falloff = 5.0
            elif visual_range < 1000.0:
                fog_falloff = 3.0
            else:
                fog_falloff = 2.0
            optional_fields["fog_falloff"] = fog_falloff
            optional_fields["scattering_intensity"] = float(
                np.clip(3.0 - visual_range / 1000.0, 1.0, 3.0)
            )
        if visual_range < 500.0:
            optional_fields["mie_scattering_scale"] = 2.0

        # Some CARLA builds expose fewer WeatherParameters fields.
        for field_name, value in optional_fields.items():
            if hasattr(w, field_name):
                try:
                    setattr(w, field_name, float(value))
                except (AttributeError, TypeError, ValueError):
                    pass

        self.world.set_weather(w)

    # ---------------------------------------------------------------- actors
    def blueprint_for(self, a: Actor):
        lib = self.world.get_blueprint_library()
        if a.kind == "pedestrian":
            return self.rng.choice(list(lib.filter("walker.pedestrian.*")))
        types = BASE_TYPES.get(a.category, ["car"])
        cands = [b for b in lib.filter("vehicle.*") if b.get_attribute("base_type").as_str() in types
                 and not any(k in b.id for k in SKIP_BLUEPRINTS)]
        for b in cands:                    # measure each candidate once, far from the scene
            if b.id not in self.extents:
                tmp = self.world.spawn_actor(b, carla.Transform(carla.Location(0, 0, 500 + len(self.extents) * 10)))
                tmp.set_simulate_physics(False)
                self.extents[b.id] = tmp.bounding_box.extent
                tmp.destroy()
        return min(cands, key=lambda b: abs(2 * self.extents[b.id].x - a.length) + abs(2 * self.extents[b.id].y - a.width))

    def spawn(self, sc: Scenario) -> dict:
        lib = self.world.get_blueprint_library()
        night = sc.env["sun_elev_deg"] < 5
        out = {}
        for a in sc.actors.values():
            x, y, h, _ = a.pose(0.0)
            if a.kind == "obstacle":       # a long low kerb or barrier: a row of street barriers along it
                bp = lib.find("static.prop.streetbarrier")
                n = max(1, int(a.length / 2.0))
                props = []
                for k in range(n):
                    d = -a.length / 2 + (k + 0.5) * a.length / n
                    p = self.world.try_spawn_actor(bp, to_carla(x + d * math.cos(h), y + d * math.sin(h), h, 0.0))
                    if p:
                        props.append(p)
                out[a.name] = {"actor": None, "props": props, "blueprint": f"{len(props)} x {bp.id}"}
                continue
            bp = self.blueprint_for(a)
            if bp.has_attribute("role_name"):
                bp.set_attribute("role_name", a.name)
            if bp.has_attribute("is_invincible"):
                bp.set_attribute("is_invincible", "false")
            z = 1.0 if a.kind == "pedestrian" else 0.5
            actor = None
            for dz in (0.0, 1.0, 2.0, 4.0):
                actor = self.world.try_spawn_actor(bp, to_carla(x, y, h, z + dz))
                if actor:
                    break
            if actor is None:
                raise RuntimeError(f"cannot spawn {a.name} ({bp.id})")
            if a.kind == "vehicle":
                actor.apply_control(carla.VehicleControl(brake=1.0, hand_brake=True))
                if night:
                    actor.set_light_state(carla.VehicleLightState(carla.VehicleLightState.LowBeam |
                                                                  carla.VehicleLightState.Position))
            out[a.name] = {"actor": actor, "blueprint": bp.id}
        for _ in range(SETTLE_TICKS):
            self.world.tick()
        for a in sc.actors.values():
            if out[a.name].get("actor") is not None:
                out[a.name]["bb"] = out[a.name]["actor"].bounding_box
        return out

    def start(self, a: Actor, entry: dict):
        """Put a settled actor exactly on its planned start pose with its planned initial speed."""
        act, bb = entry["actor"], entry["bb"]
        x, y, h, v = a.pose(0.0)
        tr = to_carla(x, y, h, act.get_location().z)
        if a.kind == "vehicle":
            yaw = math.radians(tr.rotation.yaw)        # put the CARLA box centre on the planned centre
            tr.location.x -= bb.location.x * math.cos(yaw) - bb.location.y * math.sin(yaw)
            tr.location.y -= bb.location.x * math.sin(yaw) + bb.location.y * math.cos(yaw)
        act.set_transform(tr)
        act.set_target_velocity(carla.Vector3D(v * math.cos(h), -v * math.sin(h), 0.0))
        if a.kind == "vehicle":
            act.apply_control(carla.VehicleControl(throttle=0.0, brake=0.0, hand_brake=False))

    def carla_boxes(self, sc: Scenario, actors: dict) -> dict:
        out = {}
        for n, e in actors.items():
            a = sc.actors[n]
            if e.get("actor") is None:      # barrier props report no collisions: test their footprint with a margin
                out[n] = box_corners(*a.pose(0.0)[:3], a.length + 2 * OBSTACLE_MARGIN_M, a.width + 2 * OBSTACLE_MARGIN_M)
                continue
            tr, bb = e["actor"].get_transform(), e["bb"]
            c = box_centre(tr, bb)
            out[n] = box_corners(c.x, -c.y, -math.radians(tr.rotation.yaw), 2 * bb.extent.x, 2 * bb.extent.y)
        return out

    # ---------------------------------------------------------------- sensors
    def attach_cameras(self, ego, bb, sat_tr: carla.Transform, sat_fov: float) -> dict:
        lib = self.world.get_blueprint_library()
        cams = {}
        z = bb.location.z + bb.extent.z + 0.15
        for name, yaw, fov in EGO_CAMERAS:
            bp = lib.find("sensor.camera.rgb")
            bp.set_attribute("image_size_x", str(self.cam_w))
            bp.set_attribute("image_size_y", str(self.cam_h))
            bp.set_attribute("fov", str(fov))
            x = bb.location.x + (bb.extent.x * 0.3 if abs(yaw) < 90 else -bb.extent.x * 0.95)
            y = math.copysign(bb.extent.y * 0.4, yaw) if yaw not in (0, 180) else 0.0
            cams[name] = self.world.spawn_actor(bp, carla.Transform(carla.Location(x, y, z), carla.Rotation(yaw=yaw)),
                                                attach_to=ego)
        bp = lib.find("sensor.camera.rgb")
        bp.set_attribute("image_size_x", str(self.sat_size[0]))
        bp.set_attribute("image_size_y", str(self.sat_size[1]))
        bp.set_attribute("fov", str(sat_fov))
        cams["SATELLITE"] = self.world.spawn_actor(bp, sat_tr)
        return cams

    def attach_collision(self, actors: dict, log: list, t_ref: list):
        bp = self.world.get_blueprint_library().find("sensor.other.collision")
        names = {e["actor"].id: n for n, e in actors.items() if e.get("actor") is not None}
        names.update({p.id: n for n, e in actors.items() for p in e.get("props", [])})
        sensors = []
        for n, e in actors.items():
            if e.get("actor") is None:
                continue
            s = self.world.spawn_actor(bp, carla.Transform(), attach_to=e["actor"])
            s.listen(lambda ev, n=n: self.log_collision(log, t_ref[0], n, names.get(ev.other_actor.id, ev.other_actor.type_id),
                                                        ev.normal_impulse))
            sensors.append(s)
        return sensors

    @staticmethod
    def log_collision(log: list, t: float, actor: str, other: str, imp):
        """One entry per touch: a contact that lasts several frames is merged, keeping its largest impulse."""
        imp = math.sqrt(imp.x ** 2 + imp.y ** 2 + imp.z ** 2)
        last = next((e for e in reversed(log) if e["actor"] == actor and e["other"] == other), None)
        if last and t - last["t_last"] <= 0.25:
            last["t_last"] = round(t, 3)
            last["impulse_Ns"] = max(last["impulse_Ns"], round(imp, 1))
        else:
            log.append({"t": round(t, 3), "t_last": round(t, 3), "actor": actor, "other": other, "impulse_Ns": round(imp, 1)})

    # ---------------------------------------------------------------- one scenario
    def play(self, sc: Scenario, out_dir: Path, ego_name: str | None):
        out_dir.mkdir(parents=True, exist_ok=True)
        self.load_road(sc.xodr)
        self.set_sync(True)
        self.set_weather(sc.env)
        spawned, sensors = {}, []
        try:
            spawned = self.spawn(sc)
            movers = [a for a in sc.actors.values() if a.kind != "obstacle"]
            for plan_actor in movers:
                if plan_actor.kind == "vehicle":
                    vehicle = spawned[plan_actor.name].get("actor")
                    if vehicle is not None:
                        factor = apply_friction_by_weather(vehicle, sc.env)
                        print(
                            f"[Friction] {plan_actor.name}: factor={factor:.2f}, "
                            f"surface={sc.env.get('road_surface', 'dry')}, "
                            f"precip={sc.env.get('precip_mmh', 0.0)} mm/h"
                        )
            vehicles = [a for a in movers if a.kind == "vehicle"]
            ego = sc.actors[ego_name] if ego_name else next(
                (a for a in vehicles if a.category in ("car", "van", "truck", "bus")), vehicles[0])
            followers = {a.name: (VehicleFollower if a.kind == "vehicle" else WalkerFollower)(
                a, spawned[a.name]["actor"], spawned[a.name]["bb"], self.dt) for a in movers}

            # satellite camera: straight down over the planned paths up to the contact, narrow lens
            t_show = sc.t_contact + AFTER_S if sc.t_contact is not None else sc.t_max
            plans = {a.name: np.array([a.pose(k * self.dt)[:2] for k in range(int(t_show / self.dt) + 1)]) for a in movers}
            pts = np.vstack(list(plans.values()))
            lo, hi = pts.min(axis=0) - 8, pts.max(axis=0) + 8
            centre = (lo + hi) / 2
            sw, sh = self.sat_size
            across = max(float(hi[0] - lo[0]), float(hi[1] - lo[1]) * sw / sh, 30.0)   # map x runs across the picture
            sat_h = 120.0                   # higher looks more orthographic but the haze washes the picture out
            sat_fov = math.degrees(2 * math.atan(across / 2 / sat_h))
            sat_tr = carla.Transform(carla.Location(centre[0], -centre[1], sat_h), carla.Rotation(pitch=-90, yaw=-90))
            cams = self.attach_cameras(spawned[ego.name]["actor"], spawned[ego.name]["bb"], sat_tr, sat_fov)
            sensors += cams.values()
            queues = {n: queue.Queue() for n in cams}
            for n, c in cams.items():
                c.listen(queues[n].put)
            col_log, t_ref = [], [0.0]
            sensors += self.attach_collision(spawned, col_log, t_ref)
            K = intrinsics(sw, sh, sat_fov)
            sat_inv = np.array(sat_tr.get_inverse_matrix())
            plan_px = {n: project(np.c_[p[:, 0], -p[:, 1], np.zeros(len(p))], K, sat_inv) for n, p in plans.items()}

            writers = Videos(out_dir, self.fps, [n for n, _, _ in EGO_CAMERAS], (self.cam_w, self.cam_h), self.sat_size)
            rows, tracks = [], {a.name: [] for a in movers}
            contact = None
            for a in movers:
                self.start(a, spawned[a.name])
            for k in range(int(round(sc.t_max / self.dt))):
                # the first tick applies the start pose and then integrates one step, so after tick k the state is
                # at t = (k + 1) dt; the control set before tick k (k > 0) is for the step from k dt to (k + 1) dt
                t = (k + 1) * self.dt
                if k:
                    for f in followers.values():
                        f.step(k * self.dt) if contact is None else f.release()
                t_ref[0] = t
                frame = self.world.tick()
                if contact is None:
                    pairs = overlapping(self.carla_boxes(sc, spawned))
                    touched = sorted({tuple(sorted((e["actor"], e["other"]))) for e in col_log
                                      if e["other"] in sc.actors})
                    if pairs or touched:
                        contact = {"t": round(t, 3), "carla_box_pairs": pairs, "collision_sensor_pairs": touched}
                for a in movers:
                    act = spawned[a.name]["actor"]
                    tr, vel = act.get_transform(), act.get_velocity()
                    c = box_centre(tr, spawned[a.name]["bb"])
                    px, py, ph, pv = a.pose(t)
                    rows.append([round(t, 3), a.name, f"{c.x:.3f}", f"{-c.y:.3f}", f"{c.z:.3f}",
                                 f"{-math.radians(tr.rotation.yaw):.4f}", f"{math.hypot(vel.x, vel.y):.3f}",
                                 f"{px:.3f}", f"{py:.3f}", f"{ph:.4f}", f"{pv:.3f}",
                                 *(f"{u:.3f}" for u in followers[a.name].last),
                                 "follow" if contact is None or contact["t"] == round(t, 3) else "released"])
                    tracks[a.name].append((c.x, c.y, c.z))
                images = {n: get_frame(q, frame) for n, q in queues.items()}
                labels = {r[1]: f"{r[1]} {float(r[6]) * 3.6:.0f} km/h" for r in rows[-len(movers):]}
                writers.write(images, t, ego.name, tracks, plan_px, labels, K, sat_inv)
                if contact is not None and t >= contact["t"] + AFTER_S - 1e-6:
                    break
            writers.close()
        finally:
            for s in sensors:
                if s.is_listening:
                    s.stop()
                s.destroy()
            for e in spawned.values():
                if e.get("actor") is not None:
                    e["actor"].destroy()
                for p in e.get("props", []):
                    p.destroy()
            self.world.tick()
            self.set_sync(False)

        with open(out_dir / "trajectories.csv", "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["t_s", "actor", "x_m", "y_m", "z_m", "heading_rad", "speed_mps",
                        "plan_x_m", "plan_y_m", "plan_heading_rad", "plan_speed_mps", "throttle", "brake", "steer", "mode"])
            w.writerows(rows)
        events = {"scenario": sc.name, "ego": ego.name, "fps": self.fps,
                  "environment": sc.env, "coordinates": "OpenDRIVE frame of road.xodr, box centre, heading from +x",
                  "actors": {n: {"kind": sc.actors[n].kind, "category": sc.actors[n].category,
                                 "plan_size_m": [sc.actors[n].length, sc.actors[n].width],
                                 "carla_blueprint": e["blueprint"],
                                 "carla_size_m": [round(2 * e["bb"].extent.x, 3), round(2 * e["bb"].extent.y, 3)] if "bb" in e else None}
                             for n, e in spawned.items()},
                  "planned_contact": {"t": sc.t_contact, "pairs": plan_contacts(sc, sc.t_contact) if sc.t_contact is not None else []},
                  "carla_contact": contact,
                  "tracking_error_before_contact": tracking_errors(rows, contact["t"] if contact else None),
                  "collision_sensor": col_log}
        (out_dir / "events.json").write_text(json.dumps(events, indent=1, ensure_ascii=False), encoding="utf-8")
        return events


def tracking_errors(rows: list, t_contact: float | None) -> dict:
    """Per actor: largest and last distance between the CARLA and the planned centre, and the speeds, in the
    frames before the contact."""
    out = {}
    for r in rows:
        if t_contact is not None and r[0] >= t_contact - 1e-6:
            continue
        e = math.hypot(float(r[2]) - float(r[7]), float(r[3]) - float(r[8]))
        d = out.setdefault(r[1], {"max_m": 0.0, "before_contact_m": 0.0, "speed_before_contact_mps": 0.0,
                                  "plan_speed_mps": 0.0})
        d["max_m"] = round(max(d["max_m"], e), 3)
        d["before_contact_m"] = round(e, 3)
        d["speed_before_contact_mps"], d["plan_speed_mps"] = float(r[6]), float(r[10])
    return out


# ============================================================================== video
def intrinsics(w: int, h: int, fov: float) -> np.ndarray:
    f = w / (2 * math.tan(math.radians(fov) / 2))
    return np.array([[f, 0, w / 2], [0, f, h / 2], [0, 0, 1]])


def get_frame(q: queue.Queue, frame: int) -> np.ndarray:
    while True:
        img = q.get(timeout=30.0)
        if img.frame >= frame:
            return np.frombuffer(img.raw_data, dtype=np.uint8).reshape(img.height, img.width, 4)[:, :, :3].copy()


class Videos:
    """mp4 writers for the six cameras, their 3x2 mosaic and the satellite view."""

    def __init__(self, out: Path, fps: int, cams: list[str], size: tuple[int, int], sat: tuple[int, int]):
        self.out, self.fps, self.cams = out, fps, cams
        w, h = size
        fourcc = cv2.VideoWriter_fourcc(*"mp4v")
        self.files = {n: out / f"cam_{n}.mp4" for n in cams}
        self.files["MOSAIC"] = out / "cameras.mp4"
        self.files["SATELLITE"] = out / "satellite.mp4"
        dims = {**{n: (w, h) for n in cams}, "MOSAIC": (3 * w, 2 * h), "SATELLITE": sat}
        self.w = {n: cv2.VideoWriter(str(p), fourcc, fps, dims[n]) for n, p in self.files.items()}

    def write(self, images: dict, t: float, ego: str, tracks: dict, plans: dict, labels: dict, K: np.ndarray, inv: np.ndarray):
        for n in self.cams:
            img = images[n]
            self.w[n].write(img)
            label(img, n.replace("_", " "), (10, 28))
        mosaic = np.vstack([np.hstack([images[n] for n in self.cams[:3]]), np.hstack([images[n] for n in self.cams[3:]])])
        label(mosaic, f"ego {ego}   t = {t:5.2f} s", (10, mosaic.shape[0] - 14))
        self.w["MOSAIC"].write(mosaic)
        sat = images["SATELLITE"]
        colours = [(0, 200, 255), (255, 120, 0), (80, 220, 80), (220, 80, 220), (0, 80, 255)]
        for n, px in plans.items():                 # planned paths: thin white
            cv2.polylines(sat, [px.astype(np.int32)], False, (235, 235, 235), 1, cv2.LINE_AA)
        for i, (n, tr) in enumerate(tracks.items()):
            px = project(np.array(tr), K, inv)
            col = colours[i % len(colours)]
            if len(px) > 1:
                cv2.polylines(sat, [px.astype(np.int32)], False, col, 2, cv2.LINE_AA)
            x, y = (int(round(v)) for v in px[-1])
            cv2.circle(sat, (x, y), 5, col, -1, cv2.LINE_AA)
            label(sat, labels[n], (x + 10, y - 10 - 26 * i), col)
        label(sat, f"t = {t:5.2f} s   white: plan, colour: CARLA", (10, 30))
        self.w["SATELLITE"].write(sat)

    def close(self):
        for w in self.w.values():
            w.release()
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:                     # mp4v plays in VLC and most desktop players; browsers need H.264
            return
        for p in self.files.values():
            tmp = p.with_suffix(".h264.mp4")
            r = subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", str(p), "-c:v", "libx264", "-pix_fmt", "yuv420p",
                                "-crf", "20", str(tmp)], capture_output=True)
            if r.returncode == 0:
                tmp.replace(p)


def project(pts: np.ndarray, K: np.ndarray, inv: np.ndarray) -> np.ndarray:
    """CARLA world points -> pixels of a CARLA camera (UE axes: x forward, y right, z up)."""
    p = inv @ np.c_[pts, np.ones(len(pts))].T
    uv = K @ np.array([p[1], -p[2], p[0]])
    return (uv[:2] / uv[2]).T


def label(img, text, org, colour=(255, 255, 255)):
    cv2.putText(img, text, org, cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 0), 4, cv2.LINE_AA)
    cv2.putText(img, text, org, cv2.FONT_HERSHEY_SIMPLEX, 0.7, colour, 2, cv2.LINE_AA)


# ============================================================================== command line
def load_zip(path: Path) -> tuple[str, str]:
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        xosc = next(n for n in names if n.endswith(".xosc"))
        xodr = next(n for n in names if n.endswith(".xodr"))
        return z.read(xosc).decode("utf-8"), z.read(xodr).decode("utf-8")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--xosc", type=Path, help="OpenSCENARIO file (with --xodr)")
    src.add_argument("--zip", type=Path, help="NN.zip with road.xodr and scenario.xosc")
    src.add_argument("--cases", type=Path, help="folder searched for NN.zip, e.g. simulationAPI/output/web/cases")
    ap.add_argument("--xodr", type=Path, help="OpenDRIVE file (with --xosc)")
    ap.add_argument("--random", type=int, default=0, help="with --cases: run this many cases drawn at random")
    ap.add_argument("--only", nargs="*", default=[], help="with --cases: keep cases whose path contains one of these")
    ap.add_argument("--out", type=Path, default=OUTPUT)
    ap.add_argument("--ego", help="entity carrying the six cameras (default: first car)")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=2000)
    ap.add_argument("--fps", type=int, default=20)
    ap.add_argument("--cam-size", default="800x450")
    ap.add_argument("--sat-size", default="1920x1080")
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()

    jobs = []                                   # (name, xosc text, xodr text, output folder)
    if args.xosc:
        if not args.xodr:
            ap.error("--xosc needs --xodr")
        jobs.append((args.xosc.stem, args.xosc.read_text(encoding="utf-8"), args.xodr.read_text(encoding="utf-8"),
                     args.out / args.xosc.stem))
    else:
        zips = [args.zip] if args.zip else sorted(args.cases.rglob("[0-9]*.zip"))
        if args.only:
            zips = [z for z in zips if any(s in z.as_posix() for s in args.only)]
        if args.random:
            zips = random.Random(args.seed).sample(zips, min(args.random, len(zips)))
        for z in zips:
            rel = z.with_suffix("").parts[-3:]
            jobs.append(("/".join(rel), *load_zip(z), args.out.joinpath(*rel)))
    if not jobs:
        sys.exit("no scenario found")

    w, h = (int(v) for v in args.cam_size.split("x"))
    sat = tuple(int(v) for v in args.sat_size.split("x"))
    run = CarlaRun(args.host, args.port, args.fps, (w, h), sat, args.seed)
    failed = 0
    for name, xosc, xodr, out in jobs:
        print(f"[{name}]", flush=True)
        try:
            ev = run.play(Scenario(xosc, xodr, name), out, args.ego)
            print(f"  planned contact {ev['planned_contact']}\n  CARLA contact {ev['carla_contact']}\n"
                  f"  tracking {ev['tracking_error_before_contact']}\n  -> {out}", flush=True)
        except Exception:                       # one broken scenario should not end a batch
            failed += 1
            traceback.print_exc()
    print(f"done: {len(jobs) - failed} ok, {failed} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()




