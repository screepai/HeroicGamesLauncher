# Performance audit, 18 December 2026

Baseline commit `784b0890` already included library virtualization, image downscaling, catalog caching and pooled transfers. This audit covered startup library matching, navigation to game media, scrolling and Shorekeeper. The measurements isolate individual operations on Node 22.24.0 and headless Chromium. They exclude live accounts, the user's NAS, internet latency and total Electron startup time.

## Measurements

| Operation                                             | Baseline | Updated | Workload                                                                                     |
| ----------------------------------------------------- | -------: | ------: | -------------------------------------------------------------------------------------------- |
| New image after leaving a busy grid                   | 140.8 ms |  1.9 ms | Cancel 16 simulated 150 ms requests after 10 ms, then request an immediately available image |
| Client catalog sync                                   |   836 ms |  216 ms | 200 games, two simulated 2 ms filesystem checks per game                                     |
| Fresh server catalog                                  |   287 ms |  180 ms | 100 local folders with 103 visible files each                                                |
| Server catalog after invalidation                     |   290 ms |  180 ms | Same folders, existing engine fingerprints                                                   |
| Steam or Zoom install matching                        |  36.0 ms | 0.31 ms | 5,000 games and 1,000 installed records                                                      |
| GOG install matching                                  |  47.4 ms | 0.26 ms | Same inputs, retain the last duplicate                                                       |
| Additional array buffer allocation per 4 MiB response |    8 MiB |   4 MiB | Construct a Node response over a nonzero-offset buffer slice                                 |

Image and sync timings are medians of five runs. The image test mocked Electron's network stack and delivered abort signals. The sync test used an in-memory store. A 10 ms timer fired zero times during the original synchronous checks and 20–22 times during the updated checks.

Server timings are medians of five measured runs after warmup, alternating versions. Each game had three executables and 100 nested voice files. Engine detection returned a fixed result. The filesystem cache was warm. Catalog fields, fingerprints and a representative ordered manifest matched across versions. An unchanged snapshot read took about 0.02 ms in both versions, excluding HTTP.

Install matching used 11 measured runs after three warmups and checked identical output each time. The response test used 13 runs with garbage collection before construction and checked the returned bytes. The allocation figure excludes decoded pixels and GPU memory.

## Findings and decisions

1. **Game media.** Old requests could occupy every download slot after navigation. Readers now share queued and active downloads by URL. The last cancellation aborts the fetch without recording a failure. The carousel waits for the active image to load or exhaust its fallback before starting autoplay and adjacent preloads. This addresses a local delay that can compound slow delivery from the image host.
2. **Library.** Keep virtualization. After scrolling through all 2,000 games and back, 25 cards remained mounted and the collected JavaScript heap measured 4.8 MiB, up from 4.0 MiB at first render. The harness used the real grid and card components with mocked artwork, controls and IPC at 1200 × 800. Focus, menu ownership, category boundaries, list navigation and scroll restoration were checked separately. No styles changed.
3. **Startup.** Index installed records once per snapshot, preserving each store's duplicate handling. Independent profile requests start together. A rejected request no longer skips the remaining profiles. Refresh still waits for the slowest profile to settle.
4. **Shorekeeper.** Client path checks run asynchronously with up to four workers per sync. Server scans collect file statistics in batches of four per walk and accumulate catalog summaries without retaining every file record. The manifest uses the same traversal order. Existing transfer concurrency and HTTP connection reuse remain in place.
5. **Archives.** The client now accepts numbered 7z volumes. Both local inspection and upload avoid allocating an array proportional to an untrusted part number. Local inspection reports the first gap when more than 1,000 parts are missing. Complete sets have no new size limit. Tests cover real split 7z extraction and cleanup, plus RAR volume grouping with fixture bytes.

## Next measurements

1. Record a real Electron trace while switching rapidly from a cold grid to a game. Separate protocol queue time, cancellation delivery, upstream response time and first visible image. Check main-thread time in `images_cache_resize.ts` and synchronous cache lookups in `images_cache.ts` before moving decode work to another process.
2. Repeat catalog and manifest timings on the actual share during simultaneous transfers. The server validates snapshots with the library root's modification time and explicit invalidations. Nested edits made outside the server can escape that check. A disconnected share can still delay sync while filesystem calls time out.
3. Measure screenshot sync peak memory separately. `syncShorekeeperScreenshots` reads entire images and sends base64 JSON sequentially. If it dominates, evaluate streaming before increasing concurrency. The existing file resume check also relies on equal sizes, so it cannot detect changed contents of the same length.
