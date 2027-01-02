# Upgrade trial with data (0.118.1 to 0.119.0)

The scripts as they were used, kept to be turned into an acceptance script. They expect `/tmp/trial` as their directory
and a shop on port 3900; nothing in the repository runs them.

- `p1.py` to `p13.py` fill the shop through the API, in order; `p14.py` and `p15.py` check it after the upgrade.
- `snap.py` stores the API's answers and `cmp.py` compares two of them.
- `cl.py`, `p8lib.py`, `mkrest.py`, `complete.py`, `lang.py`, `sch.py` and `oa.py` are helpers; `job.cjs` queues one job.
- `w5.cjs` to `w9.cjs` walk the storefront and the panel in a browser, by language and width.
- `gw.mjs` is a stand-in payment page, `dock.sh` starts the services.
