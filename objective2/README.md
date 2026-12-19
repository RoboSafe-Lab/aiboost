# Objective 2: from crash records to logical scenarios

**View the page: https://robosafe-lab.github.io/aiboost/objective2/**

Static page for AI-BOOST Challenge 4, Component 2, Objective 2. It shows how functional scenarios from European crash records become logical scenarios: structured templates with value ranges that a simulator can sample.

- **Approach:** the five steps from crash type to parameterised logical scenario, a running example, the back-calculation of the start state, and the evidence behind every range.
- **Results:** coverage of the crash records, the scenario attributes and their confidence, the checks every range passed, an explorer of all 349 behaviour variants, and replays of concrete scenarios to first contact.

The companion page for Objective 1 is at https://robosafe-lab.github.io/aiboost/objective1/.

## Files

- `index.html`: the page.
- `data/variants.json`: per behaviour variant, its abstract scenario, condition distribution, label confidence, evidence tiers and filled value ranges.
- `data/scenes.json`: the concrete scenarios shown in the replay section.

The data files hold derived statistics and value ranges only. No raw trajectories from highD, inD or uniD are included. Dataset credits and licences are listed at the bottom of the page.
