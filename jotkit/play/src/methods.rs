use super::*;

impl Vm<'_> {
    pub(super) fn method(&mut self, receiver: Value, id: &str, args: &[Value]) -> Eval {
        let arg = |i| args.get(i).ok_or_else(invalid);
        if let Value::String(s) = receiver {
            return Ok(match id {
                "trim" => json!(s.trim()),
                "toUpperCase" => json!(s.to_uppercase()),
                "toLowerCase" => json!(s.to_lowercase()),
                "contains" => json!(s.contains(string(&self.eval(arg(0)?)?)?)),
                "startsWith" => json!(s.starts_with(string(&self.eval(arg(0)?)?)?)),
                "endsWith" => json!(s.ends_with(string(&self.eval(arg(0)?)?)?)),
                "replaceAll" => {
                    let pattern = self.eval(arg(0)?)?;
                    let with = self.eval(arg(1)?)?;
                    let (p, w) = (string(&pattern)?, string(&with)?);
                    if s.matches(p).count().saturating_mul(w.len()) > MAX_STRING {
                        return Err(limit());
                    }
                    Value::String(s.replace(p, w))
                }
                "split" => Value::Array(
                    s.split(string(&self.eval(arg(0)?)?)?)
                        .take(MAX_LIST + 1)
                        .map(|v| Value::String(v.to_owned()))
                        .collect(),
                ),
                _ => return Err(invalid()),
            });
        }
        let Value::Array(mut items) = receiver else {
            return Err(invalid());
        };
        match id {
            "last" => Ok(items.pop().unwrap_or_default()),
            "get" => Ok(items
                .get(int(&self.eval(arg(0)?)?)? as usize)
                .cloned()
                .unwrap_or_default()),
            "reverse" => {
                items.reverse();
                Ok(Value::Array(items))
            }
            "append" => {
                items.push(self.eval(arg(0)?)?);
                Ok(Value::Array(items))
            }
            "skip" => {
                let count = int(&self.eval(arg(0)?)?)?.max(0) as usize;
                items.drain(..count.min(items.len()));
                Ok(Value::Array(items))
            }
            "take" => {
                items.truncate(int(&self.eval(arg(0)?)?)?.max(0) as usize);
                Ok(Value::Array(items))
            }
            "join" => {
                let separator = self.eval(arg(0)?)?;
                let sep = string(&separator)?;
                let texts = items.iter().map(string).collect::<Eval<Vec<_>>>()?;
                let size = sep.len().saturating_mul(items.len().saturating_sub(1))
                    + texts.iter().map(|s| s.len()).sum::<usize>();
                if size > MAX_STRING {
                    return Err(limit());
                }
                Ok(Value::String(texts.join(sep)))
            }
            "reduce" | "map" | "filter" | "some" | "every" => {
                let callback = arg(0)?;
                let params = array(&callback["parameters"])?;
                let mut out = vec![];
                let mut acc = if id == "reduce" {
                    self.eval(arg(1)?)?
                } else {
                    Value::Null
                };
                for (i, item) in items.into_iter().enumerate() {
                    let value = self.scope(false, |vm| {
                        if id == "reduce" {
                            vm.local(name(params.first().ok_or_else(invalid)?)?, acc.take());
                            vm.local(name(params.get(1).ok_or_else(invalid)?)?, item.clone());
                        } else {
                            vm.local(name(params.first().ok_or_else(invalid)?)?, item.clone());
                            if let Some(index) = params.get(1) {
                                vm.local(name(index)?, json!(i));
                            }
                        }
                        vm.eval(&callback["body"])
                    })?;
                    match id {
                        "map" => out.push(value),
                        "filter" if boolean(&value)? => out.push(item),
                        "some" if boolean(&value)? => return Ok(json!(true)),
                        "every" if !boolean(&value)? => return Ok(json!(false)),
                        "reduce" => acc = value,
                        _ => (),
                    }
                }
                Ok(match id {
                    "some" => json!(false),
                    "every" => json!(true),
                    "reduce" => acc,
                    _ => Value::Array(out),
                })
            }
            _ => Err(invalid()),
        }
    }
}
