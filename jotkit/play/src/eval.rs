use super::*;

impl Vm<'_> {
    pub(super) fn eval(&mut self, expr: &Value) -> Eval {
        self.descend(|vm| {
            let value = vm.expression(expr)?;
            vm.track(&value)?;
            Ok(value)
        })
    }

    fn expression(&mut self, e: &Value) -> Eval {
        match kind(e)? {
            "number" => serde_json::from_str(string(&e["source"])?).map_err(|_| invalid()),
            "bool" | "string" | "null" => Ok(e["value"].clone()),
            "name" => {
                let id = name(e)?;
                if e["sigil"] != "&" {
                    if let Some((_, v)) = self.locals[self.start..].iter().rev().find(|x| x.0 == id)
                    {
                        return Ok(v.clone());
                    }
                }
                if let Some(value) = self.state.get(id) {
                    return Ok(value.clone());
                }
                let def = self.program.items.get(id).ok_or_else(invalid)?;
                self.scope(true, |vm| vm.eval(&def["value"]))
            }
            "list" | "tuple" => array(&e["items"])?
                .iter()
                .map(|v| self.eval(v))
                .collect::<Eval<Vec<_>>>()
                .map(Value::Array),
            "record" => {
                let mut result = match e.get("base") {
                    None => json!({}),
                    Some(base) => self.eval(base)?,
                };
                let fields = result.as_object_mut().ok_or_else(invalid)?;
                for field in array(&e["fields"])? {
                    fields.insert(name(field)?.to_owned(), self.eval(&field["value"])?);
                }
                Ok(result)
            }
            "member" => {
                let parent = self.eval(&e["object"])?;
                let key = string(&e["field"])?;
                match parent {
                    Value::String(s) => Ok(match key {
                        "length" => json!(jotkit::length(&s)),
                        "byteLength" => json!(s.len()),
                        "codePoints" => json!(s.chars().count()),
                        "utf16Length" => json!(s.encode_utf16().count()),
                        _ => return Err(invalid()),
                    }),
                    Value::Array(items) if key == "length" => Ok(json!(items.len())),
                    Value::Array(items) => items
                        .get(key.parse::<usize>().map_err(|_| invalid())?)
                        .cloned()
                        .ok_or_else(invalid),
                    Value::Object(fields) => Ok(fields.get(key).cloned().unwrap_or_default()),
                    Value::Null if e["optional"] == true => Ok(Value::Null),
                    _ => Err(invalid()),
                }
            }
            "unary" => {
                let value = self.eval(&e["value"])?;
                match string(&e["op"])? {
                    "!" => Ok(json!(!boolean(&value)?)),
                    "-" if value.is_f64() => Ok(json!(-value.as_f64().ok_or_else(invalid)?)),
                    "-" => Ok(json!(int(&value)?.wrapping_neg())),
                    "try" if value.get("$err").is_some() => Err(Flow::Return(value)),
                    "try" => value.get("$ok").cloned().ok_or_else(invalid),
                    _ => Err(invalid()),
                }
            }
            "binary" => {
                let left = self.eval(&e["left"])?;
                let op = string(&e["op"])?;
                match op {
                    "&&" if !boolean(&left)? => Ok(left),
                    "||" if boolean(&left)? => Ok(left),
                    "??" if !left.is_null() => Ok(left),
                    "catch" if left.get("$ok").is_some() => Ok(left["$ok"].clone()),
                    "catch" => self.scope(false, |vm| {
                        let error = left.get("$err").ok_or_else(invalid)?;
                        if let Some(binding) = e.get("binding") {
                            let id = name(binding)?;
                            if id != "_" {
                                vm.local(id, error.clone());
                            }
                        }
                        vm.eval(&e["right"])
                    }),
                    "&&" | "||" | "??" => self.eval(&e["right"]),
                    _ => binary(left, op, self.eval(&e["right"])?),
                }
            }
            "if" => {
                if boolean(&self.eval(&e["test"])?)? {
                    self.block(&e["then"])
                } else if let Some(other) = e.get("otherwise") {
                    self.block(other)
                } else {
                    Ok(Value::Null)
                }
            }
            "block" => self.block(&e["body"]),
            "call" => {
                let target = &e["fn"];
                let expressions = array(&e["args"])?;
                if kind(target)? == "member" {
                    let receiver = self.eval(&target["object"])?;
                    return self.method(receiver, string(&target["field"])?, expressions);
                }
                let id = name(target)?;
                let args = expressions
                    .iter()
                    .map(|v| self.eval(v))
                    .collect::<Eval<Vec<_>>>()?;
                let arg = |i| args.get(i).ok_or_else(invalid);
                match id {
                    "toString" => Ok(Value::String(match arg(0)? {
                        Value::Number(n) if n.is_f64() => {
                            n.as_f64().ok_or_else(invalid)?.to_string()
                        }
                        x => jotkit::text(x.clone())?,
                    })),
                    "Some" => Ok(arg(0)?.clone()),
                    "Ok" => Ok(json!({"$ok":arg(0)?})),
                    "Err" => Ok(json!({"$err":arg(0)?})),
                    "div" | "rem" => {
                        let a = int(arg(0)?)?;
                        let b = int(arg(1)?)?;
                        let result = if id == "div" {
                            a.checked_div(b)
                        } else {
                            a.checked_rem(b)
                        };
                        Ok(match result {
                            Some(n) => json!({"$ok":n}),
                            None => json!({"$err":"Invalid integer division"}),
                        })
                    }
                    _ => self.call(self.program.items.get(id).ok_or_else(invalid)?, &args),
                }
            }
            _ => Err(invalid()),
        }
    }

    fn block(&mut self, statements: &Value) -> Eval {
        self.scope(false, |vm| {
            let mut result = Value::Null;
            for stmt in array(statements)? {
                let value = match stmt.get("value") {
                    None => Value::Null,
                    Some(e) => vm.eval(e)?,
                };
                result = Value::Null;
                match kind(stmt)? {
                    "let" => {
                        let bindings = array(&stmt["names"])?;
                        if bindings.len() == 1 {
                            vm.local(name(&bindings[0])?, value);
                        } else {
                            for (id, v) in bindings.iter().zip(array(&value)?) {
                                vm.local(name(id)?, v.clone());
                            }
                        }
                    }
                    "assign" => {
                        let id = name(stmt)?;
                        let op = string(&stmt["op"])?;
                        let slot = vm.state.get_mut(id).ok_or_else(invalid)?;
                        *slot = if op == "=" {
                            value
                        } else {
                            binary(
                                slot.take(),
                                op.strip_suffix('=').ok_or_else(invalid)?,
                                value,
                            )?
                        };
                    }
                    "return" => return Err(Flow::Return(value)),
                    "expr" if stmt["discard"] != true => result = value,
                    "expr" => (),
                    _ => return Err(invalid()),
                }
            }
            Ok(result)
        })
    }

    pub(super) fn call(&mut self, def: &Value, args: &[Value]) -> Eval {
        let params = array(&def["params"])?;
        if params.len() != args.len() {
            return Err(invalid());
        }
        let result = self.scope(true, |vm| {
            for (p, arg) in params.iter().zip(args) {
                vm.track(arg)?;
                vm.local(name(p)?, arg.clone());
            }
            vm.block(&def["body"])
        });
        let value = match result {
            Err(Flow::Return(value)) | Ok(value) => value,
            Err(fault) => return Err(fault),
        };
        if matches!(
            def["result"]["name"].as_str(),
            Some("Result" | "Validation")
        ) && value.get("$ok").is_none()
            && value.get("$err").is_none()
        {
            Ok(json!({"$ok":value}))
        } else {
            Ok(value)
        }
    }
}

fn binary(a: Value, op: &str, b: Value) -> Eval {
    match op {
        "==" | "!=" => Ok(json!((a == b) == (op == "=="))),
        "<" | ">" | "<=" | ">=" => {
            let order = if let (Some(x), Some(y)) = (a.as_str(), b.as_str()) {
                x.cmp(y)
            } else {
                a.as_f64()
                    .ok_or_else(invalid)?
                    .partial_cmp(&b.as_f64().ok_or_else(invalid)?)
                    .ok_or_else(invalid)?
            };
            Ok(json!(match op {
                "<" => order.is_lt(),
                ">" => order.is_gt(),
                "<=" => order.is_le(),
                _ => order.is_ge(),
            }))
        }
        "+" if a.is_string() => {
            let joined = string(&a)?.to_owned() + string(&b)?;
            if joined.len() > MAX_STRING {
                return Err(limit());
            }
            Ok(Value::String(joined))
        }
        _ if a.is_f64() || b.is_f64() => {
            let x = a.as_f64().ok_or_else(invalid)?;
            let y = b.as_f64().ok_or_else(invalid)?;
            let v = match op {
                "+" => x + y,
                "-" => x - y,
                "*" => x * y,
                "/" => x / y,
                _ => return Err(invalid()),
            };
            if !v.is_finite() {
                return Err(invalid());
            }
            Ok(json!(v))
        }
        _ => {
            let x = int(&a)?;
            let y = int(&b)?;
            Ok(json!(match op {
                "+" => x.wrapping_add(y),
                "-" => x.wrapping_sub(y),
                "*" => x.wrapping_mul(y),
                _ => return Err(invalid()),
            }))
        }
    }
}
