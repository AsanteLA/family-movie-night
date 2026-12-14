# 🍿 Family Movie Night

Once a month the family votes on a movie, a Megaplex theater and a place to eat.

- **Movies:** everything released in US theaters in the 60 days before movie night, plus anything opening by movie night. Data comes from TMDB and refreshes every morning.
- **Voting:** opens 10 days before movie night at 6 PM and stays open for **48 hours**. Everyone ranks their top 3 (1st = 3 pts, 2nd = 2, 3rd = 1). People can change their vote until it closes.
- **Theater:** Megaplex Daybreak, Jordan Commons or Thanksgiving Point. Most votes wins.
- **Dinner:** for each theater, everyone can name where they'd eat (from the list or write one in). The winning theater's favorite wins.
- **Showtimes:** once voting closes, the winner's showtimes at the winning theater appear (if a Gracenote key is set up; otherwise a link to Megaplex).
- **Ties** are flagged, and the organizer makes the call.

## How it fits together

| Piece | Where | Cost |
|---|---|---|
| Website (`site/`) | GitHub Pages | Free |
| Daily movie and showtime refresh (`scripts/fetch-data.mjs`) | GitHub Actions | Free |
| Vote storage and 48-hour enforcement (`aws/`) | AWS Lambda + DynamoDB | Pennies a month or less (well inside the free tier) |

## One-time setup

### 1. Put the code on GitHub
1. Create a new **public** repository (Pages is free for public repos), e.g. `family-movie-night`, and push this folder to it.
2. In the repo: **Settings → Pages → Build and deployment → Source: GitHub Actions**.

### 2. Get a free TMDB key (movie list)
1. Sign up at themoviedb.org, then go to **Settings → API** and request a free developer key.
2. In the GitHub repo: **Settings → Secrets and variables → Actions → New repository secret**, name it `TMDB_API_KEY`, and paste either the "API Key" or the "API Read Access Token".

### 3. (Optional) Showtimes
Megaplex's website blocks automated readers, so showtimes come from Gracenote's OnConnect API (`data.tmsapi.com`). If you can get a developer key at developer.tmsapi.com, add it as a secret named `GRACENOTE_API_KEY`. Without it the site links to Megaplex for times. Showtimes usually post about a week ahead, so they show up a few days before movie night.

### 4. Deploy the vote API to AWS
You need the [AWS SAM CLI](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html) and AWS credentials on your computer.

```bash
cd aws
sam build
sam deploy --guided
```
When it asks:
- **Stack name:** `family-movie-night`
- **Region:** `us-west-2` (or any)
- **FamilyCode:** a short word everyone types once, such as `popcorn42` (it keeps strangers from voting; it is stored only in AWS)
- **AllowedOrigin:** your Pages address with no path, e.g. `https://YOURNAME.github.io`
- Say **yes** when it asks whether the function may have no authentication (the family code handles that).

The deploy prints an **ApiUrl**. Put it in `site/config.json` as `"apiUrl"`, then run `npm run sync` and push.

### 5. Make it yours
Edit `site/config.json`:
- `family`: everyone's names, as they'll tap them
- `organizer`: who breaks ties
- `schedule`: `movieNightWeekday` (0 = Sunday … 6 = Saturday) and `movieNightNth` (2 = second one of the month), `pollOpensDaysBefore`, `pollOpensHour`
- `schedule.overrides`: move a single month, e.g. `"2027-03": { "date": "2027-03-20", "pollOpens": "2027-03-08T19:00" }`
- `theaters`: double-check the addresses. Set `url` to each theater's Megaplex page if you'd like the links to go straight there.

Edit `site/restaurants.json` to add your favorites near each theater. The starter list is short, so check each place is still open.

**Whenever you change `config.json` or `schedule.mjs`, run `npm run sync`** (it copies them into `aws/src/`), push, and run `sam build && sam deploy` again if the family, schedule or theaters changed. The build checks that the copies match.

### 6. Share it
Send the family one link that has the code built in, so nobody has to type it:

```
https://YOURNAME.github.io/family-movie-night/?code=popcorn42
```

## Try it before setup
Until `apiUrl` is set, the site runs in **practice mode**: votes are saved only in your browser. Add `?demo=open` or `?demo=closed` to the address to see each stage.

```bash
npm test                                  # schedule, scoring and vote API tests
TMDB_API_KEY=... npm run build            # builds _site/ with real movie data
python3 -m http.server -d _site 8000      # then open http://localhost:8000/?demo=open
```

## Credits
Movie data and posters from [TMDB](https://www.themoviedb.org/). This product uses the TMDB API but is not endorsed or certified by TMDB.
