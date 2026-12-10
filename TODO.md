# TODO

- **Gloria Patri text:** The Canva app (simple-canva-utility, `src/services/anno-api.mjs`) hard-codes `GLORIA_PATRI_TEXT`, so Anno should return it (e.g. `liturgy.gloriaPatri.text`) to keep the text in one place.
- **Liturgical colour hex codes:** The app keeps its own `LITURGICAL_COLOR_HEX` table, so Anno could return a hex value per colour (e.g. `colour.hex`) next to the colour name.
- **Sunday date helpers:** The app computes `nextSunday`, `prevSunday` and `today` locally, so Anno's resolver could return the nearest Sunday before and after a given date.
- **Lent-period flag:** The app computes `isLentPeriod` locally, so Anno could return a boolean (e.g. `liturgy.lent` or `season.isLent`).
- **Hallelujah and Gloria texts:** If the app ever shows the Kunnia or Hallelujah texts, those should also come from Anno rather than from the app.
