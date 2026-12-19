# Objectives 3 and 4 · From logical scenarios to crash scenarios that can be simulated

- **Objective 3 (simulation API):** a logical scenario is represented by an OpenDRIVE map, an OpenSCENARIO template and its parameter distributions.
- **Objective 4 (sampling):** concrete scenarios are drawn from the distributions of a logical scenario, with the feasibility checks, replays and simulation files.

Pages: [O3](https://robosafe-lab.github.io/aiboost/objective3/) and [O4](https://robosafe-lab.github.io/aiboost/objective4/). Both use the page in this folder and read the static files in `data/` over HTTP; opening `index.html` directly from disk cannot load the data. Python, SQLite, CSV files and the simulators stay offline.

## Page structure

| Part | Content |
|---|---|
| Overview | Three steps per view, each linking to its section |
| Logical scenarios | Choose a logical scenario and see its description and map; the parameter table; how the two joint distributions (encounter and environment) work, with plots; how they are written to OpenSCENARIO |
| Sampling | How values are drawn from the two joint distributions; feasibility checks, success rates and reasons for rejection; the basis for the friction coefficients |
| Concrete scenarios | Collision replay; how the files of one concrete scenario fit together |

The page does not show the esmini and XSD validation results. These checks still run at export, and their results are kept in the data files.

## Standard maps (Objective 3)

Each logical scenario has one standard map, defined in `standard_maps.py`. There are 17 maps, shared by logical scenarios of the same type. Lane counts, angles, radii and lengths are preset and do not change with the sample. At junctions every road is at least about 140 m long, the main-road approach about 300 m; roads without a junction are 1.2 to 1.8 km long. The export checks that no plannable sample leaves the map.

Logical scenarios without filled data do not have a map yet.

## Parameter ranges (Objective 3)

The parameters in the upstream logical scenario templates fall into three groups:

| Parameters | What upstream provides | Written to OpenSCENARIO? |
|---|---|---|
| Speeds, body sizes, times, etc. | A range (1st to 99th percentile of the samples) and a sample file | Written as complete value sets, not as ranges |
| Geometry: crossing angle, turn radius, lane width, lateral offset, etc. | Ranges and samples for some scenarios | Not written; roads and paths use preset values |
| Road friction coefficient, illuminance | Only the name and unit; the range is empty | Friction is not written; planning and checks use literature values for the road surface. Illuminance is computed from sun altitude and weather by preset rules |

The `ParameterDeclarations` of `template.xosc` hold only names, types and default values.

The page's parameter table is split first into given and derived parameters, then coloured by the object they belong to (vehicle A, B, C, encounter, road, environment). The last column means:

| Label | Meaning |
|---|---|
| Joint distribution | Drawn together with other parameters, or drawn given another parameter |
| Independent distribution | Drawn on its own |
| Fixed value | A preset value, or the same in all samples |
| Range | Computed from other parameters, or preset by road-user type or weather; only a range is given |

Ranges in the table come from the logical scenario template. Parameters the template does not list show the range over all samples, without a separate mark. Environment parameters show the full range of possible values.

Every drawn parameter that varies (joint, conditional or independent) appears in the correlation table, and any two of them can be viewed as a 2D distribution. Derived parameters are not plotted, because they are determined by the given ones.

## Environment distribution (Objective 3)

Each functional scenario has one joint distribution of weather, road surface and sun position, shared by its logical scenarios:

```text
P(weather, road surface) × p(sun altitude | weather, road surface) × p(sun azimuth | sun altitude)
```

- Built from 858,476 police crash records from the UK, France and Belgium. Barcelona and CISS are not used.
- Sun position is computed from the time and coordinates of each crash; the altitude is smoothed with kernel density estimation. Parts with few samples are mixed with the distribution over all crashes.
- In OpenSCENARIO: one `EnvironmentAction` in the template refers to the `Env_…` parameters; `environment.xosc` in `logical.zip` represents the distribution as 256 equally weighted value sets.
- Cloud, visibility, precipitation intensity and illuminance are presets per weather type. Version 1.1 has no wet-road field, so the road surface is written as a property. The friction coefficient is used only for planning and is not written to the files; `frictionScaleFactor` is fixed at 1.
- The distribution describes recorded crashes, not conditions on the road in general.

Method details and preset values are in `CrashScenarioReconstruction/simulationAPI/README.md`.

## How samples are drawn (Objective 4)

The method of `functional2abstractv2/implementation/src/logical_to_concrete/concrete` is used, called directly by `scenario_sampler.py` with unchanged settings and seeds. The first 128 identifiers (`concrete_id`) match `outputs/06_concrete_scenarios`; later identifiers are additional draws.

The inputs are the filled logical scenarios, the frozen EVT models and the upstream process parameters. Scrambled Sobol points are taken in probability space, the free parameters are obtained by inverse transform, and the remaining values are computed with kinematic formulas. Each parameter set is drawn until it has 128 valid scenarios.

| Method | Sets it applies to | Free parameters | Can it produce new combinations? |
|---|---|---|---|
| EVT model with a t copula | highD rear-end and three-vehicle chain collisions (18 sets) | Critical TTC and both vehicles' speeds drawn jointly; time headway or braking and body sizes drawn from highD | Yes |
| Conditional combination | inD car following, highD sideswipe (4 sets) | One real state plus one real action at a similar speed | Yes |
| Real cases | The other 27 sets (29 after splitting by who strikes whom) | One real record. When all have been used, they are drawn again in a new order with a new environment | No; equivalent to replay |

- Sets with few samples reuse records; the repeated scenarios differ only in their environment. `sampling.different` is the number of distinct records used; the smallest set has only 1. Repeats add no information about the collision and must not be counted as independent samples in statistics.
- When the data of one set contain both directions of impact (KITScenes bicycle and vehicle), the draws are split by who strikes whom into two parameter sets.
- Every drawn scenario is checked on its own road surface. If it fails, the reason is recorded and a new scenario is drawn (both vehicles and environment); see the next section.
- The page lists the largest difference between the drawn scenarios and all valid samples of the logical scenario, with the test result. A test that is not significant does not mean the distributions are the same.
- 4 sets are significantly different: highD lane-drift sideswipe (largest difference 36%), lead-vehicle braking rear-end with TTC below 1.0 s and below 0.5 s, and rear-first three-vehicle chain collision with TTC below 0.5 s (17% to 19%). When upstream generated the sample files, it tried up to 20 actions for each dangerous state; Sobol sampling tries each point once, so states that are hard to match are drawn less often.
- Each scenario also gets a drawn weather, road surface and sun position, again with Sobol points and inverse transform. Environment and vehicle speed are assumed to be independent. Replayed scenarios also use the drawn environment, not that of the original crash.
- The samples show which values occur together in this data source, not how often crashes occur on real roads.

## Feasibility checks and redraws (Objective 4)

| Step | What is checked |
|---|---|
| 1 Possible values | The upstream generator's conditions, for example time headway no lower than seen in the data. All real cases pass |
| 2 Friction | The braking and cornering acceleration the plan needs is at most 95% of friction coefficient × g, and the two vehicles collide as planned |
| 3 Vehicle model | The CommonRoad single-track drift model drives the plan on the drawn road surface; it must still hit the other vehicle and stay within 0.5 m of the plan before contact |

- Success rate = valid scenarios / draws that reach step 2. Passing step 1 is counted separately; do not mix the two.
- The vehicle model covers only passenger cars and vans. Trucks, motorcycles, bicycles, pedestrians and vehicles driving straight at constant speed move as planned.
- Most rejected draws are on slippery surfaces, so the environment of valid scenarios leans slightly towards good surfaces compared with the original distribution.
- The numbers are in `data/index.json` (`rejected`, `by_surface`, `points`) and in each parameter set's `sampling`.

Friction coefficients:

| Surface | Value | Range | Basis |
|---|---|---|---|
| Dry | 0.8 | 0.7–1.0 | UN R13-H Annex 6 (anti-lock braking): dry road about 0.8; VTI 911A: 0.8–1.0; Wong: 0.8–0.9 |
| Wet | 0.7 | 0.5–0.8 | EU 228/2011 Annex V (tyre wet grip) test surface: 0.7 ± 0.1; VTI: 0.7–0.8; Wong: asphalt 0.5–0.7 |
| Ice or snow | 0.2 | 0.1–0.3 | UN R13-H low-friction surface: at most 0.3; VTI: packed snow 0.20–0.30, black ice 0.15–0.30; Wong: snow 0.2, ice 0.1 |

References: Wallman and Åström, VTI meddelande 911A (2001), p. 36; Wong, *Theory of Ground Vehicles* (1993), peak values, cited from a web source and not checked against the book. Crash data combine ice and snow into one class, so 0.2 is a compromise; wet black ice is only 0.05–0.10. Regulatory values describe test surfaces, not statistics of ordinary roads.

## How collision trajectories are generated

Trajectories are planned by `collision_planner.py`; no recorded trajectory is used.

1. **From the sample:** initial speeds, body sizes and time to contact. In addition, car-following sets use the lead vehicle's braking, CISS uses the recorded impact speed, and highD sideswipe uses the lateral speed.
2. **Preset:** only the path shapes and the meeting point, one per collision type.
3. **Start position from the sample:** the distance travelled before contact is computed from the sampled speeds and measured back from the meeting point, so each instance starts at a different place.
4. **Speed:** constant by default. CISS changes speed uniformly from the recorded initial speed to the recorded impact speed. The only adjustment is for turns: if the sampled speed is too fast for the preset curve, the vehicle slows uniformly to the speed the road surface allows, finishing before the curve when time permits. CISS impact speeds are not adjusted.
5. **Road surface:** friction coefficients are dry 0.8, wet 0.7 and ice or snow 0.2 (basis in the previous section). Planning uses only 80% of it, with at most 5 m/s² when turning and 3 m/s² when changing lanes. The more slippery the road, the slower the turn and the longer the lane change; if there is not enough time, the vehicle is already partway through the lane change at the start. Samples that still need more than 95% of the available friction are redrawn.
6. **Approach:** if the constant-speed approach is longer than 15 s, the scenario starts 15 s before contact; the collision is unchanged.
7. **Check:** a rotated-rectangle contact engine checks the time and the faces of first contact. When speeds change, the approach speed is at least 1/8 of the change; otherwise the contact time shifts noticeably with the simulator's time step.

In **three-vehicle chain collisions**, both contact times come from the sample. When two vehicles overlap by 5 cm after contact, they take a common speed, computed as a perfectly inelastic collision of equal masses, as in the sample model. The 5 cm makes sure the contact is detected reliably: with a gap of exactly 0, esmini misses it.

Sample information not used: crossing angle, turn radius, lateral offset, and the pedestrian's walking direction relative to the vehicle. These geometric quantities are still preset.

## Roads and scenario files

- **Roads:** standard maps, OpenDRIVE 1.7. Junctions are written as `junction` elements with one connecting road per turn, and lanes linked end to end.
- **Pedestrian crossings:** `<object type="crosswalk">` with an outline; the stripes are separate `roadMark` objects.
- **Signs and traffic lights:** `<signal>`, with `country` and `type` giving the meaning. Give-way signs use German code 205, pedestrian-crossing signs 350, and traffic lights the generic OpenDRIVE code 1000001. They are presets; the data contain no information on traffic control. Traffic lights flash amber and do not decide who has right of way.
- **Appearance:** neither standard defines how these look; each simulator uses its own models. A simulator that does not know a code shows a substitute or nothing, which does not affect vehicle motion.
- **Scenarios:** OpenSCENARIO 1.1. The files of a single instance contain no parameters; all values are written out. How the traffic-light state (`off;flashing;off`) is interpreted is up to each simulator; the standard does not define it.

## Data files

All are generated in one run by the exporter; do not edit them by hand. Run from the root of the `CrashScenarioReconstruction` repository:

```powershell
.venv\Scripts\python.exe simulationAPI\run.py all --site ..\aiboost-web\objective3
```

| Path | Content |
|---|---|
| `data/index.json` | Counts per stage, functional scenarios, all logical scenarios and their status |
| `data/logical/{id}.json` | Participants, parameter sets, map identifier, list of instances and XML excerpts. `columns` gives each parameter's name, object, dependencies, sample range and template range; `drawn_columns` lists the parameters in the joint distribution |
| `data/environment/{functional scenario}.json` | Joint environment distribution in 1° cells |
| `data/maps/{map}.xodr`, `{map}.json` | Standard map files, and the coordinates and validation results the page uses for drawing |
| `data/stats/{id}/{set}/{scope}.json` | For every pair in `drawn_columns`: 2D counts, Pearson and Spearman correlation. `scope` is `drawn` (the drawn samples) or `source` (all valid samples of the logical scenario) |
| `data/cases/{id}/{set}/` | `road.xodr`, `template.xosc`, `distribution.xosc`, `logical.zip` (these three files plus `environment.xosc`) |
| `NN.xosc`, `NN.zip`, `NN.json` in the same folder | Scenario file of one instance, its stand-alone archive, environment, validation results, and three trajectories: planned (`reference`), esmini, and vehicle model (`commonroad`, with first-contact time and largest deviation) |

`data/example/` holds the complete files of one parameter set (highD rear-end, TTC below 2.76 s): the `distribution.xosc` in `example.zip` contains all 128 value sets, and `example.json` gives its identifier and counts. OpenSCENARIO 1.1 stochastic distributions describe single parameters only and cannot express correlation, so joint distributions are written as complete value sets (`ParameterValueSet`). All 128 sets have been run in esmini as template plus value set. Other parameter sets publish only the up to 8 sets shown.

In `{id}`, `+` is replaced by `-`. Instances are identified by `concrete_id`; the first 8 to pass the checks are shown.

The full samples are not published. They are kept in `simulationAPI/output/samples/{id}/{set}/`: `samples.csv` (each sample's values, environment and status), and `distribution.xosc`, `environment.xosc`, `template.xosc` and `road.xodr` covering all feasible samples.

Not published: recorded trajectories, recording identifiers, local paths and logs. Before public release, a project member still needs to confirm that each dataset's licence allows publishing these statistics and instance parameters.

## Validation

- Each ZIP is first unpacked into an empty folder, then run in esmini 3.12.2 with a 0.001 s step. Template plus value set is also run for each set.
- Samples not shown on the page are also run in esmini one by one; only the contact times are checked.
- Pass conditions: the right pair of road users makes contact, each contact time differs by at most 0.005 s, and centre positions before the last contact differ by at most 0.02 m.
- Results are written to `checks` in `NN.json` and are not shown on the page.
- OpenSCENARIO files pass the 1.1 XSD; OpenDRIVE files pass the 1.7 XSD.
- SUMO cannot play OpenSCENARIO. It is used here only to check the roads: the network is imported and SUMO's own vehicles drive every turn. This does not count as the scenario passing.

## Not yet done

- [ ] A second full simulation tool (candidates: IPG CarMaker or VTD; licences needed).
- [ ] How often each type of scenario occurs on real roads. Without these data, the samples cannot be converted into crash probabilities.
- [ ] Confirm the pages on the GitHub Pages sub-path and on a real phone after pushing.
