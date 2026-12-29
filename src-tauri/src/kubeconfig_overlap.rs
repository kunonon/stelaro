//! Finds definitions with the same name but different contents across the files listed in
//! KUBECONFIG. Like kubectl, only the earlier file's definition is used, so the paths of discarded
//! definitions are shown in the UI. The contents of definitions are not returned.

use std::collections::HashMap;

use kube::config::{Kubeconfig, NamedContext};
use serde::Serialize;
use serde_json::Value;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum OverlapKind {
    Context,
    Cluster,
    User,
}

/// A name whose differing definitions are in 2 or more files.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Overlap {
    kind: OverlapKind,
    name: String,
    /// File of the definition used.
    used: String,
    /// Files of definitions discarded because their contents differ from the one used.
    ignored: Vec<String>,
}

/// Takes files in merge order and collects overlaps. Contents (including secrets) are held only
/// until merging is done.
#[derive(Default)]
pub(crate) struct Overlaps {
    first: HashMap<(OverlapKind, String), (String, Value)>,
    found: Vec<Overlap>,
}

impl Overlaps {
    /// path is the file this kubeconfig was read from. Relative paths were already resolved against
    /// the file's location on reading, so definitions written the same way but pointing to
    /// different files are different.
    pub(crate) fn add(&mut self, path: &str, kubeconfig: &Kubeconfig) {
        for item in &kubeconfig.contexts {
            self.see(OverlapKind::Context, &item.name, path, item);
        }
        for item in &kubeconfig.clusters {
            self.see(OverlapKind::Cluster, &item.name, path, item);
        }
        for item in &kubeconfig.auth_infos {
            self.see(OverlapKind::User, &item.name, path, item);
        }
    }

    fn see(&mut self, kind: OverlapKind, name: &str, path: &str, item: &impl Serialize) {
        let Ok(mut value) = serde_json::to_value(item) else {
            return;
        };
        // The order of HashMaps in kube's types is not fixed.
        value.sort_all_objects();
        let key = (kind, name.to_owned());
        let Some((used, first)) = self.first.get(&key) else {
            self.first.insert(key, (path.to_owned(), value));
            return;
        };
        if used == path || *first == value {
            return;
        }
        let known = self
            .found
            .iter_mut()
            .find(|overlap| overlap.kind == kind && overlap.name == name);
        match known {
            Some(overlap) if overlap.ignored.iter().any(|ignored| ignored == path) => {}
            Some(overlap) => overlap.ignored.push(path.to_owned()),
            None => self.found.push(Overlap {
                kind,
                name: name.to_owned(),
                used: used.clone(),
                ignored: vec![path.to_owned()],
            }),
        }
    }

    pub(crate) fn finish(self) -> Vec<Overlap> {
        self.found
    }
}

/// Overlaps involving the context and the cluster and user it points to.
pub(crate) fn of_context(overlaps: &[Overlap], named: &NamedContext) -> Vec<Overlap> {
    let context = named.context.as_ref();
    overlaps
        .iter()
        .filter(|overlap| match overlap.kind {
            OverlapKind::Context => overlap.name == named.name,
            OverlapKind::Cluster => context.is_some_and(|context| context.cluster == overlap.name),
            OverlapKind::User => {
                context.is_some_and(|context| context.user.as_ref() == Some(&overlap.name))
            }
        })
        .cloned()
        .collect()
}
