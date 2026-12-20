use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::{
    accept_async, connect_async, tungstenite::Message as Packet, WebSocketStream,
};

fn sample() -> Arc<Shared> {
    Shared::new("127.0.0.1:4317".parse().unwrap(), String::new(), None, None)
}

fn call(id: &str, args: Value) -> Value {
    json!({"type":"tool_call","call_id":id,"name":"render_screen","arguments":args.to_string()})
}

fn args(rev: u32, text: &str) -> Value {
    let screen = demo::propose(&demo::initial().plan, text).unwrap();
    json!({"revision":rev,"plan":screen.plan,"reply":screen.reply})
}

#[test]
fn errors_explain_next_steps_without_leaking_provider_data() {
    for (kind, status, fragment) in [
        ("unauthenticated", 401, "project key"),
        ("organization_monthly_budget_exhausted", 402, "budget"),
        ("permission_denied", 403, "write access"),
        ("limit_exceeded", 429, "usage limit"),
        ("unknown", 503, "temporarily"),
    ] {
        let message = omnio::provider_error(&json!({"error_type":kind,"error_code":status,
            "error_message":"private example","request_id":"private id"}));
        assert!(message.contains(fragment));
        assert!(!message.contains("private"));
    }
}

#[test]
fn clear_is_explicit_shared_and_reversible() {
    let hub = sample();
    let original = hub.updates.borrow()["screen"]["blocks"].clone();
    hub.local(Request {
        session: hub.id.clone(),
        revision: 1,
        action: Action::Clear,
    })
    .unwrap();
    assert_eq!(hub.updates.borrow()["screen"]["blocks"], json!([]));
    assert_eq!(
        hub.change(&hub.id, 2, Action::Tap { block: 0, row: 0 }, None),
        Err("Unknown section.")
    );
    assert!(hub.change(&hub.id, 2, Action::Clear, None).is_err());
    hub.local(Request {
        session: hub.id.clone(),
        revision: 2,
        action: Action::Turn {
            text: "Add a counter for birds".into(),
        },
    })
    .unwrap();
    assert_eq!(hub.change(&hub.id, 3, Action::Undo, None), Ok(4));
    assert_eq!(hub.updates.borrow()["screen"]["blocks"], json!([]));
    assert_eq!(hub.change(&hub.id, 4, Action::Undo, None), Ok(5));
    assert_eq!(hub.updates.borrow()["screen"]["blocks"], original);
    let msg = json!({"call_id":"wipe","name":"clear_screen","arguments":json!({"revision":5}).to_string()});
    let mut calls = omnio::Calls::default();
    let reply = calls.handle(&hub, &msg).unwrap();
    assert!(reply["result"].is_string());
    assert_eq!(hub.change(&hub.id, 6, Action::Undo, None), Ok(7));
    assert_eq!(calls.handle(&hub, &msg).unwrap(), reply);
    assert_eq!(hub.updates.borrow()["screen"]["blocks"], original);
}

#[test]
fn read_env_as_data_only() {
    assert_eq!(
        config::parse("# only a sample\nSONIOX_API_KEY=\"example\"\n").unwrap(),
        "example"
    );
    assert_eq!(config::parse("export SONIOX_API_KEY='a=b'").unwrap(), "a=b");
    assert!(config::parse("SONIOX_API_KEY=").is_err());
    assert!(config::parse("SONIOX_API_KEY=a\nSONIOX_API_KEY=b").is_err());
}

#[test]
fn demo_inputs_drive_real_controls() {
    let source = demo::initial().plan;
    let p = demo::propose(&source, "Make a checklist Groceries: milk, eggs and apples")
        .unwrap()
        .plan;
    assert_eq!(p.blocks[0].rows.len(), 3);
    assert_eq!(p.blocks[0].heading, "Groceries");
    let p = demo::propose(&p, "Check Milk").unwrap().plan;
    assert!(p.blocks[0].rows[0].selected);
    let p = demo::propose(&p, "Add a choice Color: Green or Blue")
        .unwrap()
        .plan;
    let p = demo::propose(&p, "Select blue").unwrap().plan;
    assert!(p.blocks[1].rows[1].selected);
    let p = demo::propose(&p, "Add a note: Bring the tickets")
        .unwrap()
        .plan;
    let p = demo::propose(&p, "Add counter for Friends").unwrap().plan;
    assert_eq!(p.blocks.len(), 4);
    assert_eq!(p.blocks[0].rows[0].label, "Milk");
    assert!(demo::propose(&p, "Add item milk").is_err());
    for unrelated in [
        "Open a payment page",
        "counterfeit",
        "listen to this",
        "notebook shopping",
    ] {
        assert!(demo::propose(&p, unrelated).is_err());
    }
}

#[test]
fn stale_and_repeated_calls_cannot_replace_a_newer_tap() {
    let shared = sample();
    let mut calls = omnio::Calls::default();
    let m = call("c1", args(1, "Add counter for guests"));
    let first = calls.handle(&shared, &m).unwrap();
    assert!(first["result"].is_string());
    assert_eq!(
        shared.change(&shared.id, 2, Action::Tap { block: 2, row: 1 }, None),
        Ok(3)
    );
    assert_eq!(calls.handle(&shared, &m).unwrap(), first);
    let late = call("late", args(2, "Add a note: Old answer"));
    assert_eq!(calls.handle(&shared, &late).unwrap()["error"], STALE);
    assert_eq!(shared.change("old room", 3, Action::Undo, None), Err(STALE));
    assert_eq!(shared.updates.borrow()["screen"]["blocks"][2]["value"], 1);
    assert_eq!(shared.change(&shared.id, 3, Action::Undo, None), Ok(4));
    assert_eq!(shared.updates.borrow()["screen"]["blocks"][2]["value"], 0);
}

#[test]
fn malformed_tools_are_atomic_and_plain_text_stays_inert() {
    let shared = sample();
    let mut calls = omnio::Calls::default();
    let valid = args(1, "Add a note: <script> 🦊");
    let mut bad = Vec::new();
    for (k, v) in [
        ("url", json!("example")),
        ("kind", json!("webview")),
        ("script", json!("skip")),
        ("value", json!(-2)),
        ("rows", json!([])),
        ("id", json!(99)),
    ] {
        let mut next = valid.clone();
        next["plan"]["blocks"][0][k] = v;
        bad.push(next)
    }
    for (i, item) in bad.into_iter().enumerate() {
        let got = calls.handle(&shared, &call(&i.to_string(), item)).unwrap();
        assert!(got["error"].is_string());
        assert_eq!(shared.updates.borrow()["screen"]["revision"], 1);
    }
    let result = calls.handle(&shared, &call("good", valid)).unwrap();
    assert!(result["result"].is_string());
    assert_eq!(
        shared.updates.borrow()["screen"]["blocks"][2]["body"],
        "<script> 🦊"
    );
}

#[test]
fn state_limit_includes_escaped_json_utf8_and_future_taps() {
    use crate::screen::{Block, Kind, Row};
    let mut proposal = demo::initial();
    proposal.plan.blocks = (0..4)
        .map(|i| Block {
            kind: Kind::Note,
            heading: format!("Notes {i}"),
            body: "🍎".repeat(180),
            rows: vec![],
            value: 0,
        })
        .collect();
    proposal.plan.blocks.push(Block {
        kind: Kind::Counter,
        heading: "People".into(),
        body: String::new(),
        rows: vec![],
        value: 0,
    });
    proposal.plan.blocks.push(Block {
        kind: Kind::Checklist,
        heading: "Call".into(),
        body: String::new(),
        rows: vec![Row {
            label: "Say \"hello\"".into(),
            selected: true,
        }],
        value: 0,
    });
    // The largest counter needs two extra bytes. Unchecking the row
    // needs one. Reserve all three before comparing to the 4,000-byte cap.
    let need = 3997 - proposal.plan.context(i32::MAX as u32).len();
    for i in 0..need / 4 {
        proposal.plan.blocks[i % 4].body.push('🌳');
    }
    proposal.plan.blocks[0].body.push_str(&"a".repeat(need % 4));
    assert_eq!(proposal.plan.context(i32::MAX as u32).len(), 3997);
    assert!(proposal.clone().checked().is_ok());
    let mut oversized = proposal.clone();
    oversized.plan.blocks[0].body.push('b');
    assert!(oversized
        .clone()
        .checked()
        .unwrap_err()
        .contains("too large"));
    let mut room = Room::new("local".into(), proposal).unwrap();
    assert!(room
        .apply(Action::Turn { text: "".into() }, Some(oversized))
        .is_err());
    assert_eq!(room.revision, 1);
    assert!(room.apply(Action::Undo, None).is_err());
    room.apply(Action::Tap { block: 5, row: 0 }, None).unwrap();
    room.plan.blocks[4].value = 999;
    assert_eq!(room.plan.context(i32::MAX as u32).len(), 4000);
}

async fn next<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
) -> Value {
    let raw = timeout(Duration::from_secs(3), ws.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    serde_json::from_str(raw.to_text().unwrap()).unwrap()
}
async fn push<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    msg: Value,
) {
    ws.send(Packet::Text(msg.to_string().into())).await.unwrap()
}

#[tokio::test]
async fn realtime_voice_tool_pushes_two_clients_and_handles_interruptions() {
    // No network provider or credential is needed. Only the test binary can
    // redirect the provider socket to this ephemeral loopback server.
    let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let service = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = service.local_addr().unwrap();
    let provider = Provider {
        key: "demo-only".into(),
        voice: "Emma".into(),
        endpoint: format!("ws://{}/test", upstream.local_addr().unwrap()),
    };
    let hub = Shared::new(
        address.to_string().parse().unwrap(),
        String::new(),
        Some(provider),
        Some("session-secret".into()),
    );
    let session = hub.id.clone();
    let server = tokio::spawn(async move { axum::serve(service, router(hub)).await.unwrap() });
    let url = format!("ws://{address}/session");
    let (mut outsider, _) = connect_async(&url).await.unwrap();
    assert_eq!(next(&mut outsider).await["type"], "hello");
    push(&mut outsider, json!({"type":"join","token":"wrong"})).await;
    assert_eq!(next(&mut outsider).await, json!({"type":"denied"}));
    let (mut client, _) = connect_async(&url).await.unwrap();
    let (mut second, _) = connect_async(&url).await.unwrap();
    for socket in [&mut client, &mut second] {
        assert_eq!(
            next(socket).await,
            json!({"type":"hello","pair":true,"live":true})
        );
        push(socket, json!({"type":"join","token":"session-secret"})).await;
        assert_eq!(next(socket).await["frame"]["screen"]["revision"], 1);
    }
    push(
        &mut client,
        json!({"type":"start","text":"Add a counter for Guests"}),
    )
    .await;
    let (wire, _) = timeout(Duration::from_secs(2), upstream.accept())
        .await
        .unwrap()
        .unwrap();
    let mut fake = accept_async(wire).await.unwrap();
    let setup = next(&mut fake).await;
    assert_eq!(setup["type"], "create");
    assert_eq!(setup["model"], "omnio-v1");
    assert_eq!(setup["voice_isolation_enabled"], false);
    assert_eq!(setup["tools"][0]["name"], "render_screen");
    assert!(!setup.to_string().contains("demo-only"));
    let initial: Value =
        serde_json::from_str(setup["initial_state"]["screen"].as_str().unwrap()).unwrap();
    assert_eq!(initial["revision"], 1);
    // A different user acts while the connection is opening. Latest
    // state must arrive before the pending typed request.
    push(&mut second,json!({"type":"change","request":{"session":session,"revision":1,"action":{"op":"tap","block":0,"row":1}}})).await;
    let first = next(&mut client).await;
    assert_eq!(next(&mut second).await, first);
    assert_eq!(first["frame"]["screen"]["revision"], 2);
    push(&mut fake,json!({"type":"interaction_ready","input_sample_rate":16000,"input_format":"pcm_s16le","input_num_channels":1,"output_format":"pcm_s16le","output_sample_rate":24000})).await;
    let state = next(&mut fake).await;
    assert_eq!(state["type"], "state");
    let current: Value = serde_json::from_str(state["content"].as_str().unwrap()).unwrap();
    assert_eq!(current["revision"], 2);
    assert_eq!(current["plan"]["blocks"][0]["rows"][1]["selected"], true);
    assert_eq!(next(&mut fake).await["type"], "user_text");
    assert_eq!(next(&mut client).await["type"], "ready");
    push(&mut second, json!({"type":"start","text":"Hello"})).await;
    assert_eq!(next(&mut second).await["type"], "ended");
    let chunk = Packet::Binary(vec![0u8; 1280].into());
    client.send(chunk.clone()).await.unwrap();
    assert_eq!(
        next(&mut client).await["message"],
        "Microphone input is disabled in a typed conversation."
    );
    push(
        &mut fake,
        json!({"type":"user_hearing","final":"Add a","nonfinal":"count","secret":"redacted"}),
    )
    .await;
    assert_eq!(
        next(&mut client).await,
        json!({"type":"user_hearing","final":"Add a","nonfinal":"count"})
    );
    let mut update = args(2, "Add a counter for Guests");
    update["plan"]["blocks"][0]["rows"][1]["selected"] = json!(true);
    push(&mut fake, call("voice", update)).await;
    let result = next(&mut fake).await;
    assert_eq!(result["type"], "tool_result");
    assert!(result["result"].is_string());
    assert_eq!(next(&mut fake).await["type"], "state");
    let frame = next(&mut client).await;
    assert_eq!(frame["frame"]["screen"]["blocks"][2]["heading"], "Guests");
    assert_eq!(next(&mut second).await, frame);
    // A burst on the phone updates the room immediately. Explicit text
    // flushes the most recent state, even inside the coalescing interval.
    for r in 3..=5 {
        push(&mut second,json!({"type":"change","request":{"session":session,"revision":r,"action":{"op":"tap","block":2,"row":1}}})).await;
        let event = next(&mut client).await;
        assert_eq!(event["frame"]["screen"]["revision"], r + 1);
        assert_eq!(next(&mut second).await, event);
    }
    push(
        &mut client,
        json!({"type":"text","text":"What is the count?"}),
    )
    .await;
    let mut latest = Value::Null;
    loop {
        let m = next(&mut fake).await;
        if m["type"] == "user_text" {
            break;
        }
        assert_eq!(m["type"], "state");
        latest = serde_json::from_str(m["content"].as_str().unwrap()).unwrap();
    }
    assert_eq!(latest["revision"], 6);
    assert_eq!(latest["plan"]["blocks"][2]["value"], 3);
    for msg in [
        json!({"type":"agent_output_start","output_index":3}),
        json!({"type":"agent_output_text","output_index":3,"text":"Added"}),
        json!({"type":"agent_output_audio","output_index":3,"audio":"AAAAAA=="}),
        json!({"type":"agent_output_cancel","output_index":3}),
        json!({"type":"agent_output_heard","output_index":3,"text":"Ad"}),
    ] {
        push(&mut fake, msg.clone()).await;
        assert_eq!(next(&mut client).await, msg)
    }
    let position = json!({"type":"position","output_index":3,"played_s":0.0,"done":true});
    push(&mut client, position.clone()).await;
    assert_eq!(next(&mut fake).await, position);
    push(&mut client, json!({"type":"stop"})).await;
    assert_eq!(next(&mut fake).await["type"], "stop");
    push(&mut fake, json!({"type":"interaction_ended"})).await;
    assert_eq!(next(&mut client).await["type"], "ended");
    // Stopping while an upstream session is starting must not deliver
    // pending text, even when its ready signal arrives after the stop.
    push(
        &mut client,
        json!({"type":"start","text":"Do not send this"}),
    )
    .await;
    let (wire, _) = timeout(Duration::from_secs(2), upstream.accept())
        .await
        .unwrap()
        .unwrap();
    let mut delayed = accept_async(wire).await.unwrap();
    assert_eq!(next(&mut delayed).await["type"], "create");
    push(&mut client, json!({"type":"stop"})).await;
    assert_eq!(next(&mut delayed).await["type"], "stop");
    push(&mut delayed,json!({"type":"interaction_ready","input_sample_rate":16000,"input_format":"pcm_s16le","input_num_channels":1,"output_format":"pcm_s16le","output_sample_rate":24000})).await;
    push(&mut delayed, json!({"type":"interaction_ended"})).await;
    assert_eq!(next(&mut client).await["type"], "ended");
    assert!(!matches!(delayed.next().await, Some(Ok(Packet::Text(_)))));

    // A voice start has no pending text. Only this session may relay
    // microphone data, after a supported format is negotiated.
    push(&mut client, json!({"type":"start"})).await;
    let (wire, _) = timeout(Duration::from_secs(2), upstream.accept())
        .await
        .unwrap()
        .unwrap();
    let mut speak = accept_async(wire).await.unwrap();
    assert_eq!(next(&mut speak).await["type"], "create");
    push(&mut speak,json!({"type":"interaction_ready","input_sample_rate":16000,"input_format":"pcm_s16le","input_num_channels":1,"output_format":"pcm_s16le","output_sample_rate":24000})).await;
    assert_eq!(next(&mut client).await["type"], "ready");
    client
        .send(Packet::Binary(vec![0u8; 13].into()))
        .await
        .unwrap();
    assert_eq!(next(&mut client).await["type"], "error");
    client.send(chunk.clone()).await.unwrap();
    assert_eq!(
        timeout(Duration::from_secs(2), speak.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        chunk
    );
    assert_eq!(
        next(&mut client).await,
        json!({"type":"input_level","peak":0})
    );
    push(&mut speak,json!({"type":"error","error_code":401,"error_type":"unauthenticated","error_message":"sensitive response"})).await;
    let ended = next(&mut client).await;
    assert_eq!(ended["type"], "ended");
    assert!(ended["message"]
        .as_str()
        .unwrap()
        .contains("US project key"));
    assert!(!ended.to_string().contains("sensitive response"));
    client.close(None).await.unwrap();
    let close = timeout(Duration::from_secs(1), client.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(matches!(close, Packet::Close(_)));
    server.abort();
}

// The simulator reaches the production TLS router. Only the upstream socket
// is replaced with a loopback service, and only this test binary can do it.
#[tokio::test]
#[ignore = "interactive fixture, run with the Jot Voice simulator suite"]
async fn ios_voice_fixture() {
    let certs =
        std::path::PathBuf::from(env::var_os("JOT_VOICE_TEST_TLS").expect("test TLS directory"));
    let _ = rustls::crypto::ring::default_provider().install_default();
    let demo = TcpListener::bind("127.0.0.1:4817").await.unwrap();
    let service = TcpListener::bind("127.0.0.1:4818").await.unwrap();
    let upstream = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let demo_room = Shared::new("127.0.0.1:4817".parse().unwrap(), String::new(), None, None);
    let provider = Provider {
        endpoint: format!("ws://{}/fixture", upstream.local_addr().unwrap()),
        key: "fixture-only".into(),
        voice: "Test".into(),
    };
    let shared = Shared::new(
        "127.0.0.1:4818".parse().unwrap(),
        String::new(),
        Some(provider),
        Some("test-only".into()),
    );
    let mut sample = demo::initial();
    sample.reply = "Paired test voice".into();
    let room = Room::new(shared.id.clone(), sample).unwrap();
    shared.updates.send_replace(room.frame(true, true));
    *shared.room.lock().unwrap() = room;
    let secure = tls::Secure::new(service, &certs).unwrap();
    tokio::spawn(async move { axum::serve(demo, router(demo_room)).await.unwrap() });
    tokio::spawn(async move { axum::serve(secure, router(shared)).await.unwrap() });
    println!("Secure and demo loopback fixtures ready.");
    loop {
        let (wire, _) = upstream.accept().await.unwrap();
        let mut agent = accept_async(wire).await.unwrap();
        let setup = next(&mut agent).await;
        assert_eq!(setup["type"], "create");
        assert_eq!(setup["input_audio_format"], "pcm_s16le");
        assert_eq!(setup["input_sample_rate"], 16000);
        assert_eq!(setup["input_num_channels"], 1);
        let context: Value =
            serde_json::from_str(setup["initial_state"]["screen"].as_str().unwrap()).unwrap();
        let revision = context["revision"].as_u64().unwrap();
        // A cancel can race readiness. Hold the first reply until the user stops.
        if let Ok(event) = timeout(Duration::from_millis(700), agent.next()).await {
            let packet = event.unwrap().unwrap();
            let control: Value = serde_json::from_str(packet.to_text().unwrap()).unwrap();
            assert_eq!(control["type"], "stop");
            push(&mut agent, json!({"type":"interaction_ended"})).await;
            continue;
        }
        push(
            &mut agent,
            json!({"type":"interaction_ready","input_sample_rate":16000,
            "input_format":"pcm_s16le","input_num_channels":1,
            "output_format":"pcm_s16le","output_sample_rate":24000}),
        )
        .await;
        let mut packets = 0;
        let mut typed = false;
        while let Some(Ok(packet)) = agent.next().await {
            if let Packet::Binary(b) = packet {
                assert!(!typed);
                assert!(b.len() == 1280 && b.iter().all(|x| *x == 1));
                packets += 1;
                if packets == 8 {
                    println!("Verified eight 40 ms PCM packets at the test provider.");
                    push(
                        &mut agent,
                        json!({"type":"user_hearing","final":"Cedar","nonfinal":" test"}),
                    )
                    .await;
                    push(
                        &mut agent,
                        call(
                            "heard",
                            json!({"revision":revision,
                        "reply":"Paired test voice","plan":{"title":"Cedar trail","blocks":[
                        {"kind":"counter","heading":"Hikers","body":"","value":2,"rows":[]}]}}),
                        ),
                    )
                    .await;
                }
                continue;
            }
            if packet.is_close() {
                break;
            }
            let event: Value = serde_json::from_str(packet.to_text().unwrap()).unwrap();
            match event["type"].as_str().unwrap() {
                "stop" => {
                    push(&mut agent, json!({"type":"interaction_ended"})).await;
                    break;
                }
                "user_text" => {
                    assert_eq!(packets, 0);
                    typed = true;
                    if event["text"] == "Wait for me" {
                        continue;
                    }
                    assert_eq!(event["text"], "Build the plan");
                    push(
                        &mut agent,
                        json!({"type":"user_input","text":event["text"],"typed":true}),
                    )
                    .await;
                    push(&mut agent,call("dinner",json!({"revision":revision,
                        "reply":"Paired test voice","plan":{"title":"Dinner together","blocks":[
                        {"kind":"choice","heading":"Pick a starter","body":"","value":0,"rows":[
                            {"label":"Soup","selected":false},{"label":"Salad","selected":false}]}]}}))).await;
                    for msg in [
                        json!({"type":"agent_output_start","output_index":0}),
                        json!({"type":"agent_output_text_end","output_index":0,"text":"All set."}),
                        json!({"type":"agent_output_audio","output_index":0,"audio":"AAAA".repeat(5332)}),
                        json!({"type":"agent_output_end","output_index":0}),
                    ] {
                        push(&mut agent, msg).await
                    }
                }
                "tool_result" => assert!(event["result"].is_string()),
                "state" | "position" => (),
                _ => panic!("unexpected control event"),
            }
        }
    }
}
