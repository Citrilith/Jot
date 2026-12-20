use super::*;

impl Vm<'_> {
    pub(super) fn document(&mut self) -> Eval {
        let doc = &self.program.document;
        let mut nodes = vec![];
        self.children(&doc["children"], &mut nodes, None)?;
        let mut result = self.fields(doc, &["children"])?;
        result["children"] = Value::Array(nodes);
        Ok(result)
    }

    fn fields(&mut self, object: &Value, skip: &[&str]) -> Eval {
        let mut output = State::new();
        for (key, v) in object.as_object().ok_or_else(invalid)? {
            if skip.contains(&key.as_str()) {
                continue;
            }
            self.spend(key.len() + 48)?;
            output.insert(key.clone(), self.resolve(v)?);
        }
        Ok(Value::Object(output))
    }

    fn resolve(&mut self, v: &Value) -> Eval {
        if let Some(expr) = v.get("$expr") {
            return self.eval(expr);
        }
        match v {
            Value::Object(_) => self.fields(v, &[]),
            Value::Array(xs) => xs
                .iter()
                .map(|x| self.resolve(x))
                .collect::<Eval<Vec<_>>>()
                .map(Value::Array),
            _ => {
                self.track(v)?;
                Ok(v.clone())
            }
        }
    }

    fn children(
        &mut self,
        nodes: &Value,
        into: &mut Vec<Value>,
        inferred: Option<&Value>,
    ) -> Eval<()> {
        self.descend(|vm| {
            for node in array(nodes)? {
                if let Some(branches) = node.get("$if") {
                    for branch in array(branches)? {
                        if let Some(test) = branch.get("test") {
                            if !boolean(&vm.eval(test)?)? {
                                continue;
                            }
                        }
                        vm.children(&branch["children"], into, inferred)?;
                        break;
                    }
                } else if let Some(list) = node.get("$for") {
                    let items = vm.eval(list)?;
                    if items.is_null() {
                        continue;
                    }
                    let item = string(&node["item"])?;
                    for (i, row) in array(&items)?.iter().enumerate() {
                        vm.scope(false, |inner| {
                            inner.local(item, row.clone());
                            if let Some(index) = node["index"].as_str() {
                                inner.local(index, json!(i))
                            }
                            inner.children(&node["children"], into, row.get("id"))
                        })?;
                    }
                } else {
                    into.push(vm.node(node, inferred)?);
                }
            }
            Ok(())
        })
    }

    fn node(&mut self, node: &Value, inferred: Option<&Value>) -> Eval {
        self.nodes += 1;
        if self.nodes > MAX_LIST {
            return Err(limit());
        }
        let mut output = self.fields(node, &["children", "content", "$mapping"])?;
        if let Some(key) = inferred {
            if output["attrs"].get("key").is_none() {
                self.track(key)?;
                output["attrs"]["key"] = key.clone();
            }
        }
        if matches!(node["tag"].as_str(), Some("field" | "pagination")) {
            if let Some(id) = output["attrs"]["bind"].as_str() {
                let value = self.state.get(id).cloned().ok_or_else(invalid)?;
                self.track(&value)?;
                output["attrs"]["value"] = value;
            }
            if let Some(options) = output["attrs"]
                .get_mut("options")
                .and_then(Value::as_array_mut)
            {
                let value = node["$mapping"]["value"].as_str().unwrap_or("value");
                let label = node["$mapping"]["label"].as_str().unwrap_or("label");
                for option in options {
                    if option.is_object() {
                        *option = json!({"value": option[value], "label": option[label]})
                    }
                }
            }
        }
        if let Some(children) = node.get("children") {
            let mut values = vec![];
            self.children(children, &mut values, None)?;
            output["children"] = Value::Array(values);
        }
        if let Some(content) = node.get("content") {
            let mut values = vec![];
            for item in array(content)? {
                values.push(if item.get("tag").is_some() {
                    self.descend(|vm| vm.node(item, None))?
                } else {
                    Value::String(jotkit::text(self.resolve(item)?)?)
                });
            }
            output["content"] = Value::Array(values);
        }
        Ok(output)
    }
}
