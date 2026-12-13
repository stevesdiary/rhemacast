//! Live-detection accuracy on sermon-style speech. Needs `data/rhema.db`:
//! `cargo test -p rhema-detection --release --test subject_accuracy -- --ignored --nocapture`

use std::path::Path;
use std::time::{Duration, Instant};

use rhema_bible::BibleDb;
use rhema_detection::fusion::VerseKey;
use rhema_detection::topic::{suggest, TopicWindow};

#[derive(serde::Deserialize)]
struct Golden {
    cases: Vec<Case>,
    silent: Vec<Vec<String>>,
}

#[derive(serde::Deserialize)]
struct Case {
    name: String,
    chunks: Vec<String>,
    accept: Vec<[i32; 3]>,
}

/// What the live list shows after all chunks: each non-empty batch replaces
/// the one before it.
fn replay(db: &BibleDb, chunks: &[String], subject: bool) -> Vec<VerseKey> {
    let start = Instant::now();
    let mut window = TopicWindow::default();
    let mut shown = Vec::new();
    for (i, chunk) in chunks.iter().enumerate() {
        let batch: Vec<VerseKey> = if subject {
            window.push(chunk, start + Duration::from_secs(5 * i as u64));
            suggest(db, chunk, &window, &[], 5).into_iter().map(|s| s.key).collect()
        } else {
            db.search_verses_for_transcript(chunk, 5)
                .unwrap()
                .into_iter()
                .map(|h| VerseKey { book_number: h.book_number, chapter: h.chapter, verse: h.verse })
                .collect()
        };
        if !batch.is_empty() {
            shown = batch;
        }
    }
    shown
}

#[test]
#[ignore = "needs the local Bible database"]
fn accuracy() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../data");
    let db = BibleDb::open(&root.join("rhema.db")).expect("open data/rhema.db");
    let golden: Golden =
        serde_json::from_str(&std::fs::read_to_string(root.join("sermon-golden.json")).unwrap())
            .unwrap();

    for (label, subject) in [("before (quote matching)", false), ("after (subject)", true)] {
        let (mut first, mut top5, mut noisy) = (0, 0, 0);
        let mut missed = Vec::new();
        let started = Instant::now();
        for case in &golden.cases {
            let shown = replay(&db, &case.chunks, subject);
            let accepted =
                |k: &VerseKey| case.accept.contains(&[k.book_number, k.chapter, k.verse]);
            first += usize::from(shown.first().is_some_and(accepted));
            if shown.iter().any(accepted) {
                top5 += 1;
            } else {
                missed.push(case.name.as_str());
            }
        }
        for chunks in &golden.silent {
            noisy += usize::from(!replay(&db, chunks, subject).is_empty());
        }
        let calls: usize = golden.cases.iter().map(|c| c.chunks.len()).sum::<usize>()
            + golden.silent.iter().map(Vec::len).sum::<usize>();
        println!(
            "\n{label}: first {first}/{n}, top five {top5}/{n}, false alarms {noisy}/{s}, \
             {:?} per chunk\n  missed: {missed:?}",
            started.elapsed() / u32::try_from(calls).unwrap(),
            n = golden.cases.len(),
            s = golden.silent.len(),
        );
    }
}
