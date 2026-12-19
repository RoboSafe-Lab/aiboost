# AI-BOOST · Challenge 4 · Component 2

Each objective has its own folder and page. The site is published with GitHub Pages at <https://robosafe-lab.github.io/aiboost/>; the root address opens Objective 1.

| Objective | Folder | Page | Content |
|---|---|---|---|
| O1 | [objective1/](objective1/) | <https://robosafe-lab.github.io/aiboost/objective1/> | Camera observations: positions, velocities and interactions from video |
| O2 | [objective2/](objective2/) | <https://robosafe-lab.github.io/aiboost/objective2/> | Crash records and logical scenarios |
| O3 | [objective3/](objective3/) | <https://robosafe-lab.github.io/aiboost/objective3/> | Simulation API, maps, parameters and templates |
| O4 | [objective4/](objective4/) | <https://robosafe-lab.github.io/aiboost/objective4/> | Sampling, feasibility, replays and files |
| O5 | [objective5/](objective5/) | <https://robosafe-lab.github.io/aiboost/objective5/> | Concrete scenarios in the CARLA physics simulator and on real KITScenes roads (3D Gaussian splatting) |

All pages use the objective menu in `site.js` and `site.css`. To view the site locally, serve the repository root over HTTP.

O3 and O4 use the same explorer: `objective4/index.html` loads the script, style and data of `objective3/`. Switching between them keeps the selected logical scenario, data source and case. Old addresses of the form `objective3/?objective=4` forward to `objective4/`.
