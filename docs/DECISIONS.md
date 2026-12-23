# Design decisions

| Decision | Reason | What it costs |
| --- | --- | --- |
| Local PostgreSQL for now, migrations ready for Supabase | Owner's choice on 2026-12-22 | The Supabase run is still untested |
| The database is the queue | A task, its result and its place are saved together, so a restart cannot repeat or lose work | Suited to one team, not to very high volumes. Load was not measured. |
| Strategies are data, not code | A version can be compared, explained and replayed exactly | A new kind of condition needs a small code change |
| Decisions use only candles that had arrived | Otherwise tests look better than reality | Late data leads to more abstentions |
| Rows that record history cannot be edited, even by the website's own role | A losing decision cannot be rewritten later | Corrections are new rows |
| The final test period opens once per snapshot | Looking repeatedly turns a test into training | A new idea needs new data |
| Discovery works without a language model | It costs nothing and is repeatable. A model only proposes rules from text, with an exact quote. | Search is limited to a fixed list of variations |
| Rediscovering the same rules adds evidence to that strategy | Twins under one name would hide how often an idea was tried | None |
| The website seals keys, only the worker opens them | A flaw in the website cannot reveal a key | Both need the same `CONNECTION_KEY` |
| A saved connection has no role until you assign one | Pasting a key must not change what the agent is doing | One extra press |
| Sandbox and real work are separate in every table | Synthetic results can never count as real | Each question names its space |
| No order interface for a real broker exists | The safest permission is one that is not there | Live trading would be a separate project |
| Arabic first, both languages from one pair of texts | A missing translation fails a test instead of reaching a person | Text changes need both languages |
| A delayed bar is judged when it is received, and never filled at an earlier price | The two times are kept apart, so a decision shows both | A delayed feed gives later entries |
| Risk is worked out again at the opening price, and can only shrink | A gap can multiply the loss per unit | Some orders become smaller or are cancelled, with the reason |
| An assignment starts only when every part of it is understood | Half of a misread instruction is worse than none | Some sentences need rewording |
| Recordings are linked, not uploaded, and pictures are kept in the database up to 2 MB | One backup and one access rule cover everything | Large pictures must be reduced first |
| Each agent version has its own paper account | Results never mix, and your own balance stays yours | More accounts to look at |
| An agent can only be stricter than the accepted rules | A model cannot argue its way past them | It cannot act on an idea before that idea is an accepted version |
| No substitute when an agent loses its permission | A result must belong to the agent named beside it | A scheduled session may not run; an alert says so |
| The first complete session of a date counts in a comparison | Repeats cannot improve a result | A bad first run stays |
| Archived messages and supervisory decisions are not imported | What is not in the database cannot leak to an agent | They are read in the owner's own file |
| Only the foundation can support the baseline, and the database enforces it | Complementary knowledge cannot slip into the reference method | A RAY idea needs its own strategy |
| Retrieval, confirmed delivery and use are three records | "The agent read it" is easy to claim and hard to prove | One extra step for the agent after each retrieval |
| A study permission is separate from a trading permission | Reading lessons is not a licence to act on them | Two decisions for the owner |
| The desk names eight jobs of one engine and says so on the page | Eight characters could be read as eight AI models | Less of a show than the reference video |
| The desk shows one market at a time | Riyals and dollars cannot be added | The market is chosen at the top |
| The desk replays from stored records in the browser | Replaying must not run or change anything | A session with no records has nothing to show |

## Not received

- The two visual references named in the brief did not reach the development environment. The written description was followed. The trading desk follows a recording the owner sent later.
- The addendum v2.3 mentions brief v2.2, which was not received. The work follows v2.1 plus the addendum.
- The Lesson Import V2.4 document was not received. The work follows the review's one-line description of it: bulk import, media and visual references.
