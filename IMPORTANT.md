# Important things

This repository is **public**, so never put the family code, AWS keys or API keys in it.
Those live only where noted below.

## Addresses
| What | Where |
|---|---|
| Family website | https://asantela.github.io/family-movie-night/ |
| Link to send the family | `https://asantela.github.io/family-movie-night/?code=FAMILYCODE` (swap in the real code) |
| Code on GitHub | https://github.com/AsanteLA/family-movie-night |
| Vote API | https://52ht6r577h.execute-api.us-east-2.amazonaws.com |
| Check the API is up | open https://52ht6r577h.execute-api.us-east-2.amazonaws.com/poll in a browser |

## AWS
- **Region:** `us-east-2` (Ohio). Switch to this region in the AWS Console to see anything.
- **Stack name:** `family-movie-night` (Console → CloudFormation)
- **What it created:** a Lambda function (the vote API), a DynamoDB table (the votes) and an HTTP API.
- **The votes table is kept** even if the stack is deleted, so past votes aren't lost by accident.
- **Settings for redeploys** are saved on your Mac in `~/family-movie-night/aws/samconfig.toml`. That file includes the family code and is deliberately left out of GitHub.

## Where secrets live
| Secret | Where it's stored |
|---|---|
| Family code | AWS (Lambda setting `FAMILY_CODE`) and your Mac's `samconfig.toml` |
| TMDB key | GitHub → repo Settings → Secrets and variables → Actions → `TMDB_API_KEY` |
| Gracenote key (optional, showtimes) | same place, `GRACENOTE_API_KEY` |
| AWS access keys | your Mac, `~/.aws/credentials` |

## Common jobs
**Redeploy the vote API** (after changing family names, schedule or theaters):
```bash
cd ~/family-movie-night && git pull
cd aws && sam build && sam deploy
```

**Change the family code:**
```bash
cd ~/family-movie-night/aws
sam deploy --parameter-overrides FamilyCode=NEWCODE AllowedOrigin=https://asantela.github.io
```
Then send everyone the new link.

**Refresh the movie list now:** GitHub → Actions → "Build and publish site" → Run workflow. (It also runs by itself every morning.)

**Move one month's movie night:** add it under `schedule.overrides` in `site/config.json`, run `npm run sync`, push, then redeploy the vote API.

## Schedule (current settings)
- Movie night: 2nd Saturday of the month (January 2027 moved to the 16th)
- Voting opens 10 days before, at 6 PM Utah time, and closes 48 hours later
