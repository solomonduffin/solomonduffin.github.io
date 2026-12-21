# tI yaS

A voice game. Say a phrase, hear it backwards, copy the backwards sounds, then flip your copy and see how close it gets.

Play solo, or pass one phone around in four group games: Same clip, Own phrase, Guess the phrase and Reverse telephone.

You can listen to and redo the original as often as you like before you use it. In solo you can try the same clip again. In group games, choose between one shot and retries.

## Privacy

Recordings stay in the browser's memory. They are never uploaded, and they are gone when the page closes. The one exception is tuning mode (below), where you can save them to a file yourself. The only thing kept on the phone is your settings, player names and best scores.

## Run it

Plain files, no build step. Microphones only work on `https://` or `localhost`:

    python3 -m http.server 8000

## Files

- `phrases.js`: the phrase lists. Add your own here.
- `dsp.js`: reversing, trimming, slow-mo and scoring. No browser APIs, so it runs in Node too.
- `ear.js`: the trained filter that the scorer hears through.
- `zip.js`: packs clips for tuning mode.
- `audio.js`: microphone and speaker.
- `app.js`: the screens and game rules.

## Scoring

Your flipped try is compared with your original recording, not with a dictionary version of the phrase, so any phrase, accent or language works. Both clips become a list of sound shapes (MFCCs) every 10 ms. Silence, room noise and button taps are cut from both ends first, and pauses are skipped. Dynamic time warping lines them up through a small trained filter (`ear.js`, made from the MIT-licensed [AudioMNIST](https://github.com/soerenab/AudioMNIST) recordings) that attends to differences between speech sounds and not between voices, and the leftover difference becomes the score. To make scoring easier or harder, change `CURVE` in `dsp.js`.

## Tuning mode

Open the page with `#tune` at the end of the address. After each solo try, set what it should have scored, then save your latest 12 tries as one `.zip` of raw recordings, scores and ratings.

Fonts: Anybody and Hanken Grotesk, under the SIL Open Font License (see `fonts/`).
