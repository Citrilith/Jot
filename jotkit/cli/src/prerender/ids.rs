//! Mirror fragmentIds in host/hydration.mjs. URLs still use only unique
//! names. Repeated names receive internal IDs only for scoped ARIA targets.
use super::children;
use serde_json::Value;
use std::collections::HashMap;

type Names<'a> = HashMap<&'a str, Option<&'a Value>>;

#[derive(Default)]
struct Scope<'a> {
    parent: Option<usize>,
    names: Names<'a>,
}

#[derive(Default)]
pub(crate) struct Fragments<'a> {
    targets: Names<'a>,
    scopes: Vec<Scope<'a>>,
    // The immutable frame lives throughout rendering. Compare nodes by
    // identity, since two rows can have structurally identical headings.
    owners: HashMap<*const Value, usize>,
    generated: HashMap<*const Value, String>,
}

impl<'a> Fragments<'a> {
    pub(crate) fn new(nodes: &'a [Value], field_scope: Option<&str>) -> Self {
        let mut index = Self::default();
        index.scopes.push(Scope::default());
        let mut sources = Vec::new();
        index.visit(nodes, 0, &mut sources);

        // Allocate in reference order, skipping every authored ID. Repeated
        // references to a target (including field labels) share its ID.
        let prefix = field_scope.map(|s| format!("{s}-")).unwrap_or_default();
        let mut serial = 0;
        for source in sources {
            for attr in ["controls", "labelledby", "describedby"] {
                let Some(value) = source["aria"][attr].as_str() else {
                    continue;
                };
                for name in value.split_ascii_whitespace() {
                    if !matches!(index.targets.get(name), Some(None)) {
                        continue;
                    }
                    if let Some(target) = index.resolve(source, name) {
                        index.generated.entry(target).or_insert_with(|| loop {
                            serial += 1;
                            let id = format!("jot-ref-{prefix}{serial}");
                            if !index.targets.contains_key(id.as_str()) {
                                break id;
                            }
                        });
                    }
                }
            }
        }
        index
    }

    fn visit(&mut self, nodes: &'a [Value], parent: usize, sources: &mut Vec<&'a Value>) {
        for n in nodes.iter().filter(|n| n.is_object()) {
            let scope = if n["attrs"].get("key").is_some() {
                self.scopes.push(Scope {
                    parent: Some(parent),
                    names: Names::new(),
                });
                self.scopes.len() - 1
            } else {
                parent
            };
            if let Some(id) = n["attrs"]["id"].as_str() {
                if !id.is_empty() && !id.chars().any(|c| c.is_ascii_whitespace()) {
                    for names in [&mut self.targets, &mut self.scopes[scope].names] {
                        names.entry(id).and_modify(|v| *v = None).or_insert(Some(n));
                    }
                }
            }
            if n["aria"].is_object() {
                self.owners.insert(n, scope);
                sources.push(n);
            }
            self.visit(children(n), scope, sources);
        }
    }

    fn resolve(&self, source: &Value, name: &str) -> Option<&'a Value> {
        let owner = *self.owners.get(&std::ptr::from_ref(source))?;
        let mut current = Some(owner);
        while let Some(index) = current {
            let scope = &self.scopes[index];
            if let Some(target) = scope.names.get(name) {
                return *target;
            }
            current = scope.parent;
        }
        // A row with a missing target cannot borrow a sibling's label.
        if owner == 0 {
            return *self.targets.get(name)?;
        }
        None
    }

    pub(super) fn contains(&self, name: &str) -> bool {
        self.targets.contains_key(name)
    }

    pub(super) fn id(&self, node: &Value) -> Option<&str> {
        let name = node["attrs"]["id"].as_str()?;
        match self.targets.get_key_value(name)? {
            (id, Some(_)) => Some(*id),
            (_, None) => self
                .generated
                .get(&std::ptr::from_ref(node))
                .map(String::as_str),
        }
    }

    pub(super) fn references(&self, node: &Value, name: &str) -> Option<String> {
        let names = node["aria"][name]
            .as_str()?
            .split_ascii_whitespace()
            .filter_map(|id| self.id(self.resolve(node, id)?))
            .collect::<Vec<_>>();
        (!names.is_empty()).then(|| names.join(" "))
    }
}
