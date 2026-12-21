# tI yaS

A voice game. Say a phrase, hear it backwards, copy the backwards sounds, then flip your copy and see how close it gets.

Play solo, or pass one phone around in four group games: Same clip, Own phrase, Guess the phrase and Reverse telephone.

## Privacy

Recordings stay in the browser's memory. They are never uploaded or saved, and they are gone when the page closes. The only thing kept on the phone is your settings, player names and best scores.

## Run it

Plain files, no build step. Microphones only work on `https://` or `localhost`:

    python3 -m http.server 8000

## Files

- `phrases.js`: the phrase lists. Add your own here.
- `dsp.js`: reversing, trimming, slow-mo and scoring. No browser APIs, so it runs in Node too.
- `audio.js`: microphone and speaker.
- `app.js`: the screens and game rules.

## Scoring

Your flipped try is compared with your original recording, not with a dictionary version of the phrase, so any phrase, accent or language works. Both clips become a list of sound shapes (MFCCs) every 10 ms. Silence, room noise and button taps are cut from both ends first, and pauses are skipped. Dynamic time warping lines them up, and the leftover difference becomes the score. To make scoring easier or harder, change `CURVE` in `dsp.js`.

Fonts: Anybody and Hanken Grotesk, under the SIL Open Font License (see `fonts/`).
