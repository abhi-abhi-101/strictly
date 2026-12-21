# Running a night

This is the checklist for the person who starts a night. After the start there is nothing to do but watch.

## Before the night

1. Build and test the crew from a clean checkout:

   ```sh
   npm ci
   npm run build
   npm test
   ```

2. Load the tokens from files only you can read. They go into the environment, never into the config or a command line:

   ```sh
   set -a
   . ~/.config/strictly/github.env   # GITHUB_TOKEN for the target repository
   . ~/.config/strictly/sonar.env    # SONAR_TOKEN, optional
   set +a
   ```

   Without `SONAR_TOKEN` the gate has no SonarQube lock, so no fix merges on its own: every pull request waits for a person.

   The GitHub token needs read and write access to contents, pull requests and issues, and read access to checks.

3. Check that Issues are switched on in the target repository (Settings, General, Features). A fork has them off by default, and the crew posts the morning report there and opens an issue for every change it could not make safely.

4. Check Tirion: `tirion --version` must work, and the file named by `tirion.authFrom` in the config (by default `~/.config/strictly/tirion-auth.toml`) must hold the key block of your Tirion settings. The crew copies only that block into each item's settings file and never prints it. The night and the plug test both start the command in `tirion.command`, which is `tirion` found through PATH unless you give a full path; give one if anyone else can write to a folder on your PATH.

5. Check `strictly.config.json`: the target folder and GitHub name, the build tsconfig, the flags, and the limits. `limits.maxModelRequestsPerNight` must be above 0, or the night refuses to start. Set `report.agent` to `true` if the Reporter agent should write the report's paragraph.

6. Look at tonight's queue. The dry run opens no pull request and leaves the target's branches alone; it fetches `main` into the target folder and adds a worktree that it removes again:

   ```sh
   node dist/cli.js shift --dry-run
   ```

   The dry run plans from the survey alone. The night itself also leaves out files whose crew pull request from an earlier night still waits for a person, and sets aside items that failed on two earlier nights, so after the first night its queue can be shorter than the dry run's.

7. Make sure no stop file is left from an earlier night: `ls state/STOP` should say the file does not exist.

## Start

In a terminal that will stay open (tmux is a good idea):

```sh
npm run night
```

The supervisor starts the shift and starts it again if it crashes, up to five times, with longer pauses each time. From here on, leave it alone. Restarting an unfinished night or stopping it with Ctrl-C is logged as a person stepping in, and it ends the untouched stretch. Other changes, such as a config edit, are not logged, so make none. Node prints an ExperimentalWarning for its built-in SQLite module each time the shift starts; that is expected.

## Watch

Reading never touches the crew:

```sh
tail -f runs/<night>/night-shift.log
```

`<night>` is a date in India time. A night runs from noon to noon, so a night started before noon carries the date of the day before.

## Stop

Only for a safety problem, such as a leaked secret or the wrong repository:

```sh
touch state/STOP
```

The shift finishes the item it is working on, starts no new one, and writes the morning report. Every item left is logged as skipped because of the STOP file, so the log shows where the night was stopped.

## Pull the plug

On a live night, and only after the log says the crew has run six hours without a person: close the terminal or `kill -9` the supervisor and the shift, wait half a minute, and run `npm run night` again. The log then shows "process stopped" and "picked up again from step N of 6".

Anyone can run the same test on a small example target:

```sh
npm run plug-test                     # with Tirion installed
npm run plug-test -- --fake-tirion    # without Tirion; the output marks it as fake
```

## Morning

- The night ends when its queue is done, after `limits.nightHours`, when the night's cap of model requests is reached or when every model has used its daily quota; the item in progress finishes first. The log ends with "morning report sent" and the night's last line.
- The report is `runs/<night>/report.md`, and it is posted as the issue "Strictly morning report <night>" in the target repository. `runs/<night>/facts.json` holds every number the report uses.
- Check the run log and keep the result next to it:

  ```sh
  npm run verify-run -- runs/<night> > runs/<night>/verify-run.txt
  ```

- To build the report again later, for example after someone has dealt with the waiting pull requests:

  ```sh
  npm run report -- --night <night>
  ```

  `--no-post` writes only the file, and `--template` skips the Reporter agent.

- Commit `runs/<night>/` in a pull request. Never edit a run log by hand: the hash chain shows any change.

## Where things are

| Path | What it holds |
| --- | --- |
| `runs/<night>/events.jsonl` | the run log, one hash-chained event per line |
| `runs/<night>/night-shift.log` | the same log as plain lines |
| `runs/<night>/report.md` | the morning report |
| `runs/<night>/facts.json` | the numbers behind the report |
| `state/` | the queue, the item states, the ledger, the journals and the promotion ledger; ignored by git |
| `state/STOP` | the stop switch |
