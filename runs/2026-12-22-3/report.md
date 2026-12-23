# PR Goalie report, night of 2026-12-22-3

The crew handled several pull requests overnight with a portion successfully repaired and many marked ready. A significant number of items now require human attention due to various quality gate failures, guard rules, missing results, and unresolved conflicts. Priority should be given to reviewing the items flagged for human intervention before proceeding with the rest.

## Verdicts

| Verdict | Count | Pull requests |
| --- | --- | --- |
| ready | 63 | #1, #2, #3, #4, #5, #11, #12, #13, #14, #15, #16, #17, #18, #19, #20, #21, #22, #24, #25, #26, #27, #28, #29, #31, #32, #34, #35, #37, #39, #40, #41, #42, #43, #44, #45, #46, #47, #48, #49, #50, #52, #54, #57, #58, #59, #60, #61, #62, #64, #65, #66, #70, #71, #72, #73, #75, #76, #77, #78, #79, #81, #85, #87 |
| repaired | 5 | #30, #33, #36, #53, #69 |
| needs-human | 22 | #23, #38, #51, #55, #56, #63, #67, #68, #74, #80, #82, #83, #84, #86, #88, #89, #90, #91, #92, #93, #94, #95 |
| outdated | 0 |  |
| total | 90 |  |

## Needs a human

| Pull request | Why | Time |
| --- | --- | --- |
| #23 | the SonarQube result never arrived | 14 min |
| #38 | the SonarQube gate failed: new\_security\_rating is 3 (threshold 1), new\_duplicated\_lines\_density is 16.7 (threshold 3) | 4 min |
| #51 | SonarQube names no issue that could be repaired; the SonarQube gate failed: new\_duplicated\_lines\_density is 5.4 (threshold 3) | 1 min |
| #55 | the repair removed 7 lines from test files and added 4, and the crew will not weaken tests | 3 min |
| #56 | the SonarQube gate failed: new\_duplicated\_lines\_density is 33.3 (threshold 3) | 1 min |
| #63 | the Reviewer vetoed the repair: The fix altered the CSV test data content by removing a newline, which changes the behavior of the test case. | 2 min |
| #67 | the Guard's rule refused the repair: a comment that switches a check off was added | 1 min |
| #68 | the Guard's rule refused the repair: a comment that switches a check off was added | under 1 min |
| #74 | SonarQube names no issue that could be repaired; the SonarQube gate failed: new\_reliability\_rating is 4 (threshold 1), new\_security\_rating is 3 (threshold 1), new\_duplicated\_lines\_density is 16.8 (threshold 3) | 2 min |
| #80 | the Guard's rule refused the repair: a comment that switches a check off was added | under 1 min |
| #82 | the SonarQube gate failed: new\_security\_rating is 3 (threshold 1), new\_duplicated\_lines\_density is 16.9 (threshold 3) | 3 min |
| #83 | the Guard's rule refused the repair: a comment that switches a check off was added | 1 min |
| #84 | repair budget used; conflicts with main are unresolved | under 1 min |
| #86 | repair budget used; conflicts with main are unresolved | under 1 min |
| #88 | repair budget used; failing on the pull request but not on main: lint | 1 min |
| #89 | repair budget used; conflicts with main are unresolved | under 1 min |
| #90 | repair budget used; conflicts with main are unresolved | under 1 min |
| #91 | repair budget used; conflicts with main are unresolved | under 1 min |
| #92 | repair budget used; conflicts with main are unresolved | under 1 min |
| #93 | repair budget used; conflicts with main are unresolved | under 1 min |
| #94 | repair budget used; conflicts with main are unresolved | under 1 min |
| #95 | repair budget used; conflicts with main are unresolved | under 1 min |

## Repairs made

| Pull request | Why | Time |
| --- | --- | --- |
| #30 | nothing blocks it after the crew's repair | 12 min |
| #33 | nothing blocks it after the crew's repair | 5 min |
| #36 | nothing blocks it after the crew's repair | 1 min |
| #53 | nothing blocks it after the crew's repair | 1 min |
| #69 | nothing blocks it after the crew's repair | 1 min |

## Handoffs

- Nurse · Diagnoser to Builder · Fixer (Tirion): 11 (#23, #30, #33, #38, #51, #55, #63, #74, #82, #83, #88)
- Guard · Reviewer back to Builder · Fixer (Tirion): 0
- Set aside for you: 2 (#56, #63)

## Merge order

49 of 68 can be merged in any order, as far as was tested: only 300 of 1810 pairs were tested.

- These conflict with each other: #3, #4, #5, #11, #14, #17, #33, #39, #40, #42, #44, #46, #48, #58, #60, #64, #66, #69, #76. Merge one, then bring the others up to date.
- Suggested order: #1, #2, #12, #13, #15, #16, #18, #19, #20, #21, #22, #24, #25, #26, #27, #28, #29, #30, #31, #32, #34, #35, #36, #37, #41, #43, #45, #47, #49, #50, #52, #53, #54, #57, #59, #61, #62, #65, #70, #71, #72, #73, #75, #77, #78, #79, #81, #85, #87, #4, #17, #33, #40, #42, #48, #58, #60, #64, #66, #69, #76, #14, #44, #46, #5, #39, #3, #11

## What the crew learned

- From #33: lint (: error Expected indentation of tabs but found indent): Cause: pr-bug. Fixed: The pull request successfully fixes a linting error by correcting the indentation of processResults in papaparse.js. All checks, including linting and tests, pass cleanly.
- From #55: githubactions:S7637 (Use full commit SHA hash for this dependency.), githubactions:S6505 (Omitting "--ignore-scripts" allows lifecycle scripts to run during package installation.), githubactions:S8543 (Using dependencies without locking resolved versions is security-sensitive.), typescript:S2871 (Provide a compare function that depends on "String.localeCompare", to reliably sort elements alphabetically.), typescript:S4036 (Make sure the "PATH" variable only contains fixed, unwriteable directori…
- From #67: merge-conflict: Not enough: the Guard's rule refused the repair: a comment that switches a check off was added. Tried: resolving the conflicts with main
- From #68: merge-conflict: Not enough: the Guard's rule refused the repair: a comment that switches a check off was added. Tried: resolving the conflicts with main
- From #80: merge-conflict: Not enough: the Guard's rule refused the repair: a comment that switches a check off was added. Tried: resolving the conflicts with main
- Earlier lessons used: 13

## The night

- Time taken: 13 h 32 min (2026-12-22T15:22:43.555Z to 2026-12-23T04:54:32.041Z)
- Queue: 90 done, 0 could not be processed, 0 not finished
- Tirion runs: 23 of 60 used
- Model calls: 52 of 1500 used
