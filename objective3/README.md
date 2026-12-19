# Objective 3 · Simulation API: logical scenarios in OpenDRIVE and OpenSCENARIO

Page: <https://robosafe-lab.github.io/aiboost/objective3/>

A logical scenario is represented by an OpenDRIVE map, an OpenSCENARIO template and its parameter distributions. Sampling concrete scenarios from these distributions, the feasibility checks and the replays are Objective 4, described in [`../objective4/README.md`](../objective4/README.md).

The page reads the static files in `data/` over HTTP; opening `index.html` directly from disk cannot load the data. Python, SQLite, CSV files and the simulators stay offline. The Objective 4 page uses the same script (`app.js`), style and data as this folder.

## Page structure

| Part | Content |
|---|---|
| Overview | The three steps of the simulation API, each linking to its section |
| Logical scenarios | Choose a logical scenario and see its description and map; the parameter table; how the two joint distributions (encounter and environment) work, with plots; how they are written to OpenSCENARIO |

The page does not show the esmini and XSD validation results. These checks still run at export, and their results are kept in the data files.

## Standard maps

Each logical scenario has one standard map, defined in `standard_maps.py`. There are 17 maps, shared by logical scenarios of the same type. Lane counts, angles, radii and lengths are preset and do not change with the sample. At junctions every road is at least about 140 m long, the main-road approach about 300 m; roads without a junction are 1.2 to 1.8 km long. The export checks that no plannable sample leaves the map.

Logical scenarios without filled data do not have a map yet.

## Parameter ranges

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

## Environment distribution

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

## Roads and scenario files

- **Roads:** standard maps, OpenDRIVE 1.7. Junctions are written as `junction` elements with one connecting road per turn, and lanes linked end to end.
- **Pedestrian crossings:** `<object type="crosswalk">` with an outline; the stripes are separate `roadMark` objects.
- **Signs and traffic lights:** `<signal>`, with `country` and `type` giving the meaning. Give-way signs use German code 205, pedestrian-crossing signs 350, and traffic lights the generic OpenDRIVE code 1000001. They are presets; the data contain no information on traffic control. Traffic lights flash amber and do not decide who has right of way.
- **Appearance:** neither standard defines how these look; each simulator uses its own models. A simulator that does not know a code shows a substitute or nothing, which does not affect vehicle motion.
- **Scenarios:** OpenSCENARIO 1.1. The files of a single instance contain no parameters; all values are written out. How the traffic-light state (`off;flashing;off`) is interpreted is up to each simulator; the standard does not define it.
