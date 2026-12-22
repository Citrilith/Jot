//! Project the same catalog, agenda and seat inventory into web and native Jot.
use crate::{
    expo::Hall,
    model::{Outcome, Session, Snapshot},
    Result, BAD,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const PAGE: &str = include_str!("../views/page.jot");
pub const NATIVE: &str = include_str!("../views/native.json");
pub const CATALOG: &str = include_str!("../views/sessions.json");
// A plan entry and a seat are distinct bookable resources in the native host.
pub const PLAN: u32 = 1000;
const TRACKS: [&str; 5] = ["All", "Panels", "Play", "Workshops", "Community"];
const DAYS: [&str; 2] = ["Sat, Aug 21", "Sun, Aug 22"];
const LEVELS: [u8; 5] = [1, 2, 3, 4, 5];
struct Room(&'static str, u8, &'static str, &'static str);
const ROOMS: [Room; 9] = [
    Room(
        "arcade",
        1,
        "Citrus Arcade",
        "Left of the badge desk. Follow the green light strips to the demo stations.",
    ),
    Room(
        "tabletop",
        1,
        "Tabletop Hall",
        "Right of the lobby. Pick up a loaner game at the first table.",
    ),
    Room(
        "forge",
        2,
        "The Forge",
        "Turn left out of the lifts. Workshop supplies are by the entrance.",
    ),
    Room(
        "studio",
        2,
        "Prism Studio",
        "Across from the lifts, behind the recording booth.",
    ),
    Room(
        "grove",
        2,
        "The Grove",
        "Turn right at the gallery. Look for the mural of the floating islands.",
    ),
    Room(
        "expo",
        3,
        "Expo Hall",
        "Enter Skyward Quay from the south lobby. Cross Lantern Bridge for Willow Market, or head north for the stage and indie hub.",
    ),
    Room(
        "alley",
        4,
        "Artist Alley",
        "Follow the central aisle from the south lobby. Find artists in Inkspire Court and Emberforge on the way to the gallery.",
    ),
    Room(
        "summit",
        5,
        "Summit Stage",
        "Left of the lifts. There’s a step-free entrance by the sound booth.",
    ),
    Room(
        "terrace",
        5,
        "Sky Terrace",
        "Take the right corridor past the lounge to the glass doors.",
    ),
];
fn room(s: &str) -> Option<&'static Room> {
    ROOMS.iter().find(|r| r.0 == s)
}
fn map(slug: &str) -> String {
    format!("/desk?page=map&room={slug}")
}
fn details(id: u32) -> String {
    format!("/desk?page=details&id={id}")
}
fn clock(n: u16) -> String {
    format!(
        "{}:{:02} {}",
        (n / 60 + 11) % 12 + 1,
        n % 60,
        if n < 720 { "AM" } else { "PM" }
    )
}
pub fn validate_catalog(sessions: &[Session]) {
    let mut ids = std::collections::HashSet::new();
    for s in sessions {
        assert!(
            s.id > 0
                && s.id < PLAN
                && ids.insert(s.id)
                && (1..=2).contains(&s.day)
                && s.start < s.end
                && s.end <= 1440
                && s.seats > 0
                && room(&s.room).is_some()
                && TRACKS[1..].contains(&s.track.as_str()),
            "invalid catalog entry {}",
            s.id
        );
        assert!(
            !sessions.iter().any(|o| s.room == o.room && clash(s, o)),
            "room collision {}",
            s.id
        );
    }
}
fn clash(a: &Session, b: &Session) -> bool {
    a.id != b.id && a.day == b.day && a.start < b.end && b.start < a.end
}

#[derive(Debug, Default, Clone, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct Route {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub page: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    day: Option<u8>,
    #[serde(skip_serializing_if = "String::is_empty")]
    track: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    room: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub q: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub booth: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    hall: Option<Hall>,
}
impl Route {
    pub fn expo_hall(&self) -> Hall {
        self.hall
            .or_else(|| crate::expo::find(&self.booth).map(|p| p.hall()))
            .unwrap_or_default()
    }
    pub fn url(&self) -> String {
        let query = serde_urlencoded::to_string(self).expect("flat route");
        if query.is_empty() {
            "/desk".into()
        } else {
            format!("/desk?{query}")
        }
    }
    pub fn parse(path: &str) -> Result<Self> {
        if path == "/desk" {
            return Ok(Self::default());
        }
        serde_urlencoded::from_str(path.strip_prefix("/desk?").ok_or(BAD)?).map_err(|_| BAD)
    }
    pub fn check(&self, events: &[Session]) -> Result<()> {
        let valid = match self.page.as_str() {
            "" => {
                self.id.is_none()
                    && self.room.is_empty()
                    && matches!(self.day, None | Some(1 | 2))
                    && (self.track.is_empty() || TRACKS[1..].contains(&self.track.as_str()))
                    && self.q.len() <= 160
                    && !self.q.contains(char::is_control)
            }
            "expo" => {
                self.booth.is_empty()
                    || crate::expo::find(&self.booth)
                        .is_some_and(|p| self.hall.is_none_or(|h| p.hall() == h))
            }
            "map" => room(&self.room).is_some() || self.room.is_empty(),
            "details" | "cancel" => events.iter().any(|s| Some(s.id) == self.id),
            "tickets" | "guide" | "plan" => true,
            _ => false,
        };
        if !valid
            || (self.page != "expo" && (!self.booth.is_empty() || self.hall.is_some()))
            || (!self.page.is_empty()
                && (self.day.is_some()
                    || !self.q.is_empty()
                    || !self.track.is_empty()
                    || (self.page != "map" && !self.room.is_empty())
                    || (!matches!(self.page.as_str(), "details" | "cancel") && self.id.is_some())))
        {
            return Err(BAD);
        }
        Ok(())
    }
    pub fn named(page: &str) -> Self {
        Self {
            page: page.into(),
            ..Self::default()
        }
    }
    pub fn detail(id: u32) -> Self {
        Self {
            id: Some(id),
            ..Self::named("details")
        }
    }
    // The native search action has no referrer. Its id selects one of
    // ten public (day, track) views. Never put free text in native links.
    fn filter_id(&self) -> usize {
        let track = TRACKS.iter().position(|t| *t == self.track).unwrap_or(0);
        (self.day.unwrap_or(1) as usize - 1) * TRACKS.len() + track
    }
    pub fn search(q: &str, id: u32) -> Result<Self> {
        let index = id as usize;
        if index >= DAYS.len() * TRACKS.len() {
            return Err(BAD);
        }
        let track = index % TRACKS.len();
        Ok(Self {
            q: q.trim().into(),
            day: Some((1 + index / TRACKS.len()) as u8),
            track: if track == 0 {
                String::new()
            } else {
                TRACKS[track].into()
            },
            ..Self::default()
        })
    }
}
pub fn name(user: &str) -> &'static str {
    match user {
        "mira" => "Mira",
        "rowan" => "Rowan",
        _ => "Guest",
    }
}
fn tab(label: &str, url: String, active: bool) -> Value {
    json!({"id":label,"label":label,"url":url,"active":active})
}
fn project(s: &Session, all: &[Session], state: &Snapshot) -> Value {
    let r = room(&s.room).unwrap();
    let saved = state.saved.contains(&s.id);
    let ticket = state.tickets.get(&s.id);
    let reserved = ticket.is_some();
    let overlaps = all.iter().filter(|o| clash(s, o));
    let blocked = overlaps.clone().find(|o| state.tickets.contains_key(&o.id));
    let other = blocked.or_else(|| overlaps.clone().find(|o| state.saved.contains(&o.id)));
    let left = s
        .seats
        .saturating_sub(*state.taken.get(&s.id).unwrap_or(&0));
    let flag = if reserved {
        "Reserved"
    } else if left == 0 {
        "Full"
    } else if blocked.is_some() || (saved && other.is_some()) {
        "Overlap"
    } else {
        ""
    };
    let when = format!(
        "{}  ·  {} – {}",
        DAYS[s.day as usize - 1],
        clock(s.start),
        clock(s.end)
    );
    json!({
        "id":s.id,"slot":s.id+PLAN,"title":s.title,"speaker":s.speaker,"copy":s.description,
        "track":s.track,"duration":format!("{} min",s.end-s.start),
        "where":format!("{}  ·  Level {}",r.2,r.1),"map":map(r.0),"when":when,
        "url":details(s.id),"cancel":format!("/desk?page=cancel&id={}",s.id),
        "dayUrl":format!("/desk?day={}",s.day),"flag":flag,"saved":saved,
        "reserve":!reserved && left>0 && blocked.is_none(),"reserved":reserved,
        "code":ticket.cloned().unwrap_or_default(),
        "serial":ticket.and_then(|code|code.strip_prefix("CC-")?.parse::<u32>().ok()).unwrap_or(0),
        "availability":match left{0=>"All seats taken".to_owned(),1=>"1 seat left".into(),n=>format!("{n} seats available")},
        "conflict":match other{
            Some(o) if blocked.is_some()=>format!("You have a ticket for {} at this time. Cancel that seat first to switch.",o.title),
            Some(o)=>format!("Overlaps with {} in your plan.",o.title),
            None=>String::new()
        }
    })
}

fn floor_data(slug: &str, events: &[Session]) -> Value {
    let selected = room(slug).unwrap_or(&ROOMS[0]);
    let floors = LEVELS.map(|level| {
        tab(
            &format!("Level {level}"),
            map(ROOMS.iter().find(|r| r.1 == level).unwrap().0),
            selected.1 == level,
        )
    });
    let rooms: Vec<_> = ROOMS
        .iter()
        .filter(|r| r.1 == selected.1)
        .map(|r| tab(r.2, map(r.0), r.0 == selected.0))
        .collect();
    let shows:Vec<_>=events.iter().filter(|s|s.room==selected.0)
        .map(|s|json!({"id":s.id,"url":details(s.id),"label":format!("{}  ·  {}    {}",if s.day==1{"Sat"}else{"Sun"},clock(s.start),s.title)})).collect();
    let amenities = match selected.1 {
        1 => "Entrance   ·   Badge desk   ·   First aid",
        2 => "Quiet room   ·   Water   ·   Restrooms",
        3 => "Indie hub   ·   Food court   ·   Play tables",
        4 => "Gallery   ·   Café   ·   Sketch lounge",
        _ => "Lounge   ·   Food court   ·   Restrooms",
    };
    let directory = match selected.1 {
        3 => Hall::Expo.url(),
        4 => Hall::Alley.url(),
        _ => "",
    };
    json!({"level":format!("Level {}",selected.1),"directory":directory,"floors":floors,"rooms":rooms,"title":selected.2,"description":selected.3,"shows":shows,"amenities":amenities})
}

#[derive(Clone, Copy, PartialEq)]
pub enum Host {
    Web,
    Native,
    NativeDirectory,
}

pub fn document(
    route: &Route,
    events: &[Session],
    state: &Snapshot,
    user: &str,
    host: Host,
    notice: Option<&Outcome>,
) -> Result<Value> {
    route.check(events)?;
    let web = host == Host::Web;
    let page = route.page.as_str();
    let mut filter = route.clone();
    if !web {
        filter.q.clear();
    }
    let days = DAYS
        .iter()
        .enumerate()
        .map(|(i, label)| {
            let day = i as u8 + 1;
            tab(
                label,
                Route {
                    day: Some(day),
                    ..filter.clone()
                }
                .url(),
                route.day.unwrap_or(1) == day,
            )
        })
        .collect::<Vec<_>>();
    let tracks = TRACKS.map(|label| {
        let track = if label == "All" { "" } else { label };
        tab(
            label,
            Route {
                track: track.into(),
                ..filter.clone()
            }
            .url(),
            route.track == track,
        )
    });
    let menu = [
        ("Schedule", ""),
        ("My plan", "plan"),
        ("Tickets", "tickets"),
        ("Map", "map"),
        ("Expo", "expo"),
        ("Guide", "guide"),
    ]
    .map(|(label, key)| {
        tab(
            label,
            Route::named(key).url(),
            match page {
                "details" => "",
                "cancel" => "tickets",
                p => p,
            } == key,
        )
    });
    let mut hours = Vec::new();
    let mut count = 0;
    let mut passes = Vec::new();
    let mut detail = Value::Null;
    let mut previous = None;
    let query = route.q.to_lowercase();
    for s in events {
        let reserved = state.tickets.contains_key(&s.id);
        let visible = match page {
            "plan" => reserved || state.saved.contains(&s.id),
            "" => {
                s.day == route.day.unwrap_or(1)
                    && (route.track.is_empty() || route.track == s.track)
                    && (query.is_empty()
                        || [
                            &s.title,
                            &s.speaker,
                            &s.description,
                            &s.track,
                            room(&s.room).unwrap().2,
                        ]
                        .iter()
                        .any(|line| line.to_lowercase().contains(&query)))
            }
            _ => false,
        };
        if visible {
            if previous != Some((s.day, s.start)) {
                previous = Some((s.day, s.start));
                let label = if page == "plan" {
                    format!(
                        "{} · {}",
                        if s.day == 1 { "Sat" } else { "Sun" },
                        clock(s.start)
                    )
                } else {
                    clock(s.start)
                };
                hours.push(json!({"id":label,"time":label,"events":[]}));
            }
            hours.last_mut().unwrap()["events"]
                .as_array_mut()
                .unwrap()
                .push(project(s, events, state));
            count += 1;
        }
        if page == "tickets" && reserved {
            passes.push(project(s, events, state))
        }
        if route.id == Some(s.id) {
            detail = project(s, events, state)
        }
    }
    let data = json!({
        "expo":if page=="expo"{crate::expo::data(route.expo_hall(), &route.booth)}else{Value::Null},
        "showAtlas":host != Host::NativeDirectory,
        "page":page,"web":web,"boothPicked":!route.booth.is_empty(),"scope":if web{0}else{route.filter_id()},
        "clear":Route{q:String::new(),..route.clone()}.url(),"user":name(user),"notice":notice.map_or("",|n|&n.message),
        "error":notice.is_some_and(|n|!n.success),"menu":menu,"days":days,"tracks":tracks,
        "query":route.q,"hours":hours,"empty":count==0,"detail":detail,
        "tickets":passes,"noTickets":passes.is_empty(),
        "floor":if page=="map"{floor_data(&route.room,events)}else{Value::Null}
    });
    jot_server_views::render(PAGE, &data).map_err(|e| {
        eprintln!("CitrusCon render failed: {e}");
        crate::BUSY
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn venue_routes_preserve_floor_and_reject_mismatched_booths() {
        for (slug, level, hall) in [
            ("expo", "Level 3", Hall::Expo),
            ("alley", "Level 4", Hall::Alley),
        ] {
            let floor = floor_data(slug, &[]);
            assert_eq!(floor["floors"].as_array().unwrap().len(), 5);
            assert_eq!(floor["level"], level);
            assert_eq!(floor["directory"], hall.url());
            assert_eq!(floor["rooms"][0]["active"], true);
        }
        for query in [
            "page=expo&booth=101&hall=alley",
            "page=expo&booth=A02&hall=expo",
            "page=map&hall=alley",
            "hall=alley",
            "page=expo&hall=other",
            "page=expo&booth=none",
        ] {
            assert!(Route::parse(&format!("/desk?{query}"))
                .and_then(|r| r.check(&[]))
                .is_err());
        }
    }

    #[test]
    fn both_hosts_render_all_routes() {
        let events: Vec<Session> = serde_json::from_str(CATALOG).unwrap();
        validate_catalog(&events);
        let state = Snapshot {
            saved: [2, 4].into(),
            tickets: [(1, "CC-00001".into())].into(),
            taken: [(1, 1)].into(),
            cursor: 2,
        };
        for page in [
            "/desk",
            "/desk?day=2&track=Play",
            "/desk?page=plan",
            "/desk?page=expo",
            "/desk?page=expo&hall=alley",
            "/desk?page=expo&booth=A02",
            "/desk?page=expo&booth=101",
            "/desk?page=expo&booth=1812",
            "/desk?page=expo&booth=L20",
            "/desk?page=map&room=expo",
            "/desk?page=map&room=alley",
            "/desk?page=tickets",
            "/desk?page=map&room=forge",
            "/desk?page=cancel&id=1",
            "/desk?page=details&id=3",
            "/desk?page=guide",
        ] {
            let route = Route::parse(page).unwrap();
            for host in [Host::Web, Host::Native, Host::NativeDirectory] {
                let doc = document(&route, &events, &state, "mira", host, None).unwrap();
                if host == Host::Web {
                    let html = crate::html::document(&doc, "test", page).unwrap();
                    assert!(html.contains("CitrusCon"));
                } else {
                    assert!(!doc.to_string().contains("/desk/profile"));
                }
            }
        }
    }
}

#[test]
fn fresh_attendee_can_browse_empty_screens() {
    let events: Vec<Session> = serde_json::from_str(CATALOG).unwrap();
    let state = Snapshot {
        saved: Default::default(),
        tickets: Default::default(),
        taken: Default::default(),
        cursor: 1,
    };
    for path in ["/desk?page=plan", "/desk?page=tickets", "/desk?q=zzz"] {
        let route = Route::parse(path).unwrap();
        let doc = document(&route, &events, &state, "rowan", Host::Web, None).unwrap();
        let html = crate::html::document(&doc, "test", path)
            .unwrap_or_else(|_| panic!("Missing HTML for {path}: {}", doc["children"][1]));
        assert!(html.contains("class=\"empty\""));
    }
}
