//! What operation on what a request is. Determined from the method and path with the same rules as
//! the RequestInfo the API server uses for authorization.
//! (pkg/endpoints/request/requestinfo.go in k8s.io/apiserver).

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RequestInfo {
    /// get, list, watch, create, update, patch, delete, deletecollection
    pub verb: String,
    /// Empty for core.
    pub group: String,
    pub version: String,
    /// Plural.
    pub resource: String,
    /// None for requests on a Namespace itself.
    pub namespace: Option<String>,
    /// None for lists and for creations that write the name in the body (except when the sender
    /// passed ObjectName).
    pub name: Option<String>,
    pub subresource: Option<String>,
}

/// The name of the object being created. A creation URL has no name, so the sender puts it in the
/// extensions of http::Request.
#[derive(Clone)]
pub(crate) struct ObjectName(pub String);

impl RequestInfo {
    /// None if it is not the URL of a kind (/version, /apis and so on).
    /// path may be relative to the API server or have a prefix (such as the /k8s/clusters/… of a
    /// relay).
    pub(crate) fn of(method: &http::Method, path: &str, query: Option<&str>) -> Option<Self> {
        let segments: Vec<&str> = path.split('/').filter(|part| !part.is_empty()).collect();
        let root = segments
            .iter()
            .position(|part| matches!(*part, "api" | "apis"))?;
        let (group, version, rest) = match (segments[root], &segments[root + 1..]) {
            ("api", [version, rest @ ..]) => ("", *version, rest),
            ("apis", [group, version, rest @ ..]) => (*group, *version, rest),
            _ => return None,
        };
        let (namespace, rest) = match rest {
            // /namespaces/{name}, and its status and finalize, are the Namespace itself.
            ["namespaces", _] | ["namespaces", _, "status" | "finalize"] => (None, rest),
            ["namespaces", namespace, rest @ ..] => (Some(*namespace), rest),
            _ => (None, rest),
        };
        let (resource, rest) = rest.split_first()?;
        let name = rest.first();
        let watch = query.is_some_and(|query| {
            query
                .split('&')
                .any(|pair| matches!(pair, "watch=true" | "watch=1"))
        });
        let verb = match *method {
            http::Method::GET if watch => "watch",
            http::Method::GET if name.is_none() => "list",
            http::Method::GET => "get",
            http::Method::POST => "create",
            http::Method::PUT => "update",
            http::Method::PATCH => "patch",
            http::Method::DELETE if name.is_none() => "deletecollection",
            http::Method::DELETE => "delete",
            _ => return None,
        };
        let owned = |part: &&str| (*part).to_owned();
        Some(Self {
            verb: verb.to_owned(),
            group: group.to_owned(),
            version: version.to_owned(),
            resource: owned(resource),
            namespace: namespace.map(str::to_owned),
            name: name.map(owned),
            subresource: rest.get(1).map(owned),
        })
    }
}

#[cfg(test)]
mod tests {
    use http::Method;

    use super::*;

    /// Puts it in the form "verb group/version plural namespace/name subresource".
    fn text(method: Method, target: &str) -> Option<String> {
        let (path, query) = target
            .split_once('?')
            .map_or((target, None), |(path, query)| (path, Some(query)));
        RequestInfo::of(&method, path, query).map(|info| {
            format!(
                "{} {}/{} {} {}/{} {}",
                info.verb,
                info.group,
                info.version,
                info.resource,
                info.namespace.unwrap_or_default(),
                info.name.unwrap_or_default(),
                info.subresource.unwrap_or_default(),
            )
            .trim_end()
            .to_owned()
        })
    }

    #[test]
    fn request_target_follows_the_same_rules_as_api_server_authorization() {
        for (method, target, expected) in [
            (Method::GET, "/api/v1/pods?limit=500", "list /v1 pods /"),
            (
                Method::GET,
                "/api/v1/namespaces/shop/pods?watch=1",
                "watch /v1 pods shop/",
            ),
            (
                Method::GET,
                "/api/v1/namespaces/shop/pods/web/log?follow=true",
                "get /v1 pods shop/web log",
            ),
            // The WebSocket exec is a GET, so get.
            (
                Method::GET,
                "/api/v1/namespaces/shop/pods/web/exec?command=sh",
                "get /v1 pods shop/web exec",
            ),
            (Method::GET, "/api/v1/namespaces", "list /v1 namespaces /"),
            (
                Method::DELETE,
                "/api/v1/namespaces/shop",
                "delete /v1 namespaces /shop",
            ),
            (
                Method::PUT,
                "/api/v1/namespaces/shop/finalize",
                "update /v1 namespaces /shop finalize",
            ),
            (
                Method::DELETE,
                "/api/v1/namespaces/shop/pods?labelSelector=app%3Dweb",
                "deletecollection /v1 pods shop/",
            ),
            (
                Method::POST,
                "/apis/apps/v1/namespaces/shop/deployments",
                "create apps/v1 deployments shop/",
            ),
            (
                Method::PATCH,
                "/apis/apps/v1/namespaces/shop/deployments/web/scale",
                "patch apps/v1 deployments shop/web scale",
            ),
            (
                Method::GET,
                "/apis/rbac.authorization.k8s.io/v1/clusterroles/system:node",
                "get rbac.authorization.k8s.io/v1 clusterroles /system:node",
            ),
            // An API server with a relay prefix.
            (
                Method::GET,
                "/k8s/clusters/c-1/api/v1/nodes/a",
                "get /v1 nodes /a",
            ),
        ] {
            assert_eq!(text(method, target).as_deref(), Some(expected), "{target}");
        }
        for target in [
            "/version",
            "/api",
            "/api/v1",
            "/apis",
            "/apis/apps/v1",
            "/openapi/v3",
        ] {
            assert_eq!(text(Method::GET, target), None, "{target}");
        }
    }
}
