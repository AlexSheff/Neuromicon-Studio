# Auto-editing principles for music clips

## Implementation choices

- Treat a source file as a distinct visual asset, not merely a bucket of non-overlapping source-time ranges. The default Auto-Clip pass should assign at most one timeline appearance per canonical source file. If the track cannot be covered with unique assets, stop before reusing a file and show the coverage result; repeated assets remain an explicit opt-in.
- Keep shot duration and cut placement responsive to musical phrasing, downbeats, melodic/energy changes, and section intensity. Do not force every seam to the same beat interval.
- Use straight cuts as the normal join, with dissolves reserved for calmer or intentionally blended passages and stronger transition effects used sparingly at pronounced energy changes. Transitions should communicate a change rather than decorate every cut.
- Preserve visual variation through mixed photo/video coverage and avoid adjacent or near-adjacent repetition. Automated metadata cannot reliably infer semantic shot content or whether a visual is a good story match; that needs tags or a human review.

## Sources

- Adobe explains that the straight cut is the most common foundation, that transitions should be used purposefully and sparingly, and that special-effect transitions fit high-energy sequences: https://www.adobe.com/creativecloud/video/post-production/transitions.html
- Adobe describes cuts as serving distinct functions and recommends timing cuts to soundtrack movement, cutting on motion, and reviewing playback: https://www.adobe.com/creativecloud/video/post-production/cuts-in-film.html
- Adobe explains how wide, medium, close-up, and movement-based shots provide different context, emotion, and pacing: https://www.adobe.com/creativecloud/video/production/cinematography/camera-shots-and-angles.html
- Film Editing Pro notes that pacing depends on the material and on when to compress versus let a moment breathe, rather than simply maximizing cut speed: https://www.filmeditingpro.com/fast-vs-slow-video-editing-pacing-tips/
