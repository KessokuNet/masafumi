//! Upstream `itzg/docker-minecraft-server` `server.properties` environment
//! variable catalog and validation.
//!
//! Reference:
//! https://docker-minecraft-server.readthedocs.io/en/latest/configuration/server-properties/

use crate::error::ApiError;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PropertyKind {
    Boolean,
    Integer,
    Enum,
    String,
    List,
}

#[derive(Debug, Clone, Copy)]
pub struct ItzgPropertySpec {
    pub key: &'static str,
    /// Optional legacy/alternate env var name read from the container if `key` is absent.
    pub alias: Option<&'static str>,
    pub property: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub category: &'static str,
    pub kind: PropertyKind,
    pub options: &'static [&'static str],
    pub default_value: &'static str,
    pub min: Option<i64>,
    pub max: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ItzgPropertyDto {
    pub key: String,
    pub property: String,
    pub label: String,
    pub description: String,
    pub category: String,
    pub kind: PropertyKind,
    pub options: Vec<String>,
    pub default_value: String,
    pub min: Option<i64>,
    pub max: Option<i64>,
    /// Effective value from container environment (or Masafumi override if container isn't running).
    pub value: Option<String>,
    /// Value explicitly set in Masafumi's Compose override file, if any.
    pub override_value: Option<String>,
}

const MODE_OPTIONS: &[&str] = &["survival", "creative", "adventure", "spectator"];
const DIFFICULTY_OPTIONS: &[&str] = &["peaceful", "easy", "normal", "hard"];
const LEVEL_TYPE_OPTIONS: &[&str] = &[
    "minecraft:normal",
    "minecraft:flat",
    "minecraft:large_biomes",
    "minecraft:amplified",
    "minecraft:single_biome_surface",
];
const OP_LEVEL_OPTIONS: &[&str] = &["1", "2", "3", "4"];

pub const ITZG_SERVER_PROPERTIES: &[ItzgPropertySpec] = &[
    // --- Gameplay ---
    ItzgPropertySpec {
        key: "MODE",
        alias: Some("GAMEMODE"),
        property: "gamemode",
        label: "Game mode",
        description: "Default game mode for new players.",
        category: "gameplay",
        kind: PropertyKind::Enum,
        options: MODE_OPTIONS,
        default_value: "survival",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "FORCE_GAMEMODE",
        alias: None,
        property: "force-gamemode",
        label: "Force game mode",
        description: "Force players to join in the default game mode.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "DIFFICULTY",
        alias: None,
        property: "difficulty",
        label: "Difficulty",
        description: "Server gameplay difficulty.",
        category: "gameplay",
        kind: PropertyKind::Enum,
        options: DIFFICULTY_OPTIONS,
        default_value: "easy",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "HARDCORE",
        alias: None,
        property: "hardcore",
        label: "Hardcore",
        description: "Players are switched to spectator mode upon death.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "PVP",
        alias: None,
        property: "pvp",
        label: "PvP",
        description: "Allow players to damage each other.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "ALLOW_NETHER",
        alias: None,
        property: "allow-nether",
        label: "Allow Nether",
        description: "Allow players to travel to the Nether dimension.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "ALLOW_FLIGHT",
        alias: None,
        property: "allow-flight",
        label: "Allow flight",
        description: "Allow players to fly in Survival mode (useful for mods).",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "ENABLE_COMMAND_BLOCK",
        alias: None,
        property: "enable-command-block",
        label: "Command blocks",
        description: "Enable command blocks on the server.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "SPAWN_ANIMALS",
        alias: None,
        property: "spawn-animals",
        label: "Spawn animals",
        description: "Allow passive animals to spawn.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "SPAWN_MONSTERS",
        alias: None,
        property: "spawn-monsters",
        label: "Spawn monsters",
        description: "Allow hostile monsters to spawn.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "SPAWN_NPCS",
        alias: None,
        property: "spawn-npcs",
        label: "Spawn villagers",
        description: "Allow villagers (NPCs) to spawn.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "ANNOUNCE_PLAYER_ACHIEVEMENTS",
        alias: None,
        property: "announce-player-achievements",
        label: "Announce achievements",
        description: "Broadcast player advancements/achievements in chat.",
        category: "gameplay",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    // --- World ---
    ItzgPropertySpec {
        key: "LEVEL",
        alias: None,
        property: "level-name",
        label: "World / level name",
        description: "World directory name inside /data.",
        category: "world",
        kind: PropertyKind::String,
        options: &[],
        default_value: "world",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "SEED",
        alias: None,
        property: "level-seed",
        label: "World seed",
        description: "Seed used when generating a new world.",
        category: "world",
        kind: PropertyKind::String,
        options: &[],
        default_value: "",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "LEVEL_TYPE",
        alias: None,
        property: "level-type",
        label: "Level type",
        description: "World preset used for newly generated chunks.",
        category: "world",
        kind: PropertyKind::Enum,
        options: LEVEL_TYPE_OPTIONS,
        default_value: "minecraft:normal",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "GENERATE_STRUCTURES",
        alias: None,
        property: "generate-structures",
        label: "Generate structures",
        description: "Generate villages, temples, and other structures.",
        category: "world",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "SPAWN_PROTECTION",
        alias: None,
        property: "spawn-protection",
        label: "Spawn protection",
        description: "Radius around world spawn protected from non-op edits (0 disables).",
        category: "world",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "16",
        min: Some(0),
        max: Some(1024),
    },
    ItzgPropertySpec {
        key: "MAX_WORLD_SIZE",
        alias: None,
        property: "max-world-size",
        label: "Max world size",
        description: "Maximum world border radius in blocks.",
        category: "world",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "29999984",
        min: Some(1),
        max: Some(29_999_984),
    },
    ItzgPropertySpec {
        key: "MAX_BUILD_HEIGHT",
        alias: None,
        property: "max-build-height",
        label: "Max build height",
        description: "Maximum height players can build (legacy versions).",
        category: "world",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "256",
        min: Some(64),
        max: Some(320),
    },
    // --- Players & Access ---
    ItzgPropertySpec {
        key: "MOTD",
        alias: None,
        property: "motd",
        label: "MOTD",
        description: "Message of the day shown in the multiplayer server list.",
        category: "players",
        kind: PropertyKind::String,
        options: &[],
        default_value: "A Minecraft Server",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "MAX_PLAYERS",
        alias: None,
        property: "max-players",
        label: "Max players",
        description: "Maximum simultaneous players allowed online.",
        category: "players",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "20",
        min: Some(1),
        max: Some(100_000),
    },
    ItzgPropertySpec {
        key: "ONLINE_MODE",
        alias: None,
        property: "online-mode",
        label: "Online mode",
        description: "Authenticate connecting players against Mojang/Microsoft servers.",
        category: "players",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "ENABLE_WHITELIST",
        alias: None,
        property: "white-list",
        label: "Enable whitelist",
        description: "Restrict server access to whitelisted players.",
        category: "players",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "ENFORCE_WHITELIST",
        alias: None,
        property: "enforce-whitelist",
        label: "Enforce whitelist",
        description: "Kick online non-whitelisted players when the whitelist reloads.",
        category: "players",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "WHITELIST",
        alias: Some("ALLOW_LIST_USERS"),
        property: "whitelist.json",
        label: "Whitelist users",
        description: "Comma-separated usernames or UUIDs added to the whitelist.",
        category: "players",
        kind: PropertyKind::List,
        options: &[],
        default_value: "",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "OPS",
        alias: None,
        property: "ops.json",
        label: "Server operators (OPs)",
        description: "Comma-separated usernames or UUIDs granted operator permissions.",
        category: "players",
        kind: PropertyKind::List,
        options: &[],
        default_value: "",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "OP_PERMISSION_LEVEL",
        alias: None,
        property: "op-permission-level",
        label: "OP permission level",
        description: "Default permission level (1–4) for server operators.",
        category: "players",
        kind: PropertyKind::Enum,
        options: OP_LEVEL_OPTIONS,
        default_value: "4",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "PLAYER_IDLE_TIMEOUT",
        alias: None,
        property: "player-idle-timeout",
        label: "Idle timeout (minutes)",
        description: "Kick idle players after this many minutes (0 disables).",
        category: "players",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "0",
        min: Some(0),
        max: Some(10_080),
    },
    ItzgPropertySpec {
        key: "ENFORCE_SECURE_PROFILE",
        alias: None,
        property: "enforce-secure-profile",
        label: "Enforce secure profile",
        description: "Require Mojang-signed public keys for chat signing.",
        category: "players",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "HIDE_ONLINE_PLAYERS",
        alias: None,
        property: "hide-online-players",
        label: "Hide online players",
        description: "Omit player names from server list status queries.",
        category: "players",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "ENABLE_STATUS",
        alias: None,
        property: "enable-status",
        label: "Enable status ping",
        description: "Respond to server list status pings.",
        category: "players",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    // --- Performance & Network ---
    ItzgPropertySpec {
        key: "VIEW_DISTANCE",
        alias: None,
        property: "view-distance",
        label: "View distance",
        description: "Chunks sent to each player in every direction (2–32).",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "10",
        min: Some(2),
        max: Some(32),
    },
    ItzgPropertySpec {
        key: "SIMULATION_DISTANCE",
        alias: None,
        property: "simulation-distance",
        label: "Simulation distance",
        description: "Chunk radius around players where entities and blocks tick (3–32).",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "10",
        min: Some(3),
        max: Some(32),
    },
    ItzgPropertySpec {
        key: "MAX_TICK_TIME",
        alias: None,
        property: "max-tick-time",
        label: "Max tick time (ms)",
        description: "Watchdog timeout per tick in ms (-1 disables watchdog).",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "60000",
        min: Some(-1),
        max: Some(3_600_000),
    },
    ItzgPropertySpec {
        key: "ENTITY_BROADCAST_RANGE_PERCENTAGE",
        alias: None,
        property: "entity-broadcast-range-percentage",
        label: "Entity broadcast range (%)",
        description: "How close entities must be to players to be sent (10–1000).",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "100",
        min: Some(10),
        max: Some(1000),
    },
    ItzgPropertySpec {
        key: "NETWORK_COMPRESSION_THRESHOLD",
        alias: None,
        property: "network-compression-threshold",
        label: "Compression threshold",
        description: "Packet byte threshold for compression (-1 disables).",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "256",
        min: Some(-1),
        max: Some(65535),
    },
    ItzgPropertySpec {
        key: "SERVER_PORT",
        alias: None,
        property: "server-port",
        label: "Server port",
        description: "TCP port Minecraft listens on inside the container.",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "25565",
        min: Some(1),
        max: Some(65535),
    },
    ItzgPropertySpec {
        key: "ENABLE_RCON",
        alias: None,
        property: "enable-rcon",
        label: "Enable RCON",
        description: "Enable remote console protocol (used by Masafumi's console).",
        category: "performance",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "RCON_PORT",
        alias: None,
        property: "rcon.port",
        label: "RCON port",
        description: "Port for the RCON listener.",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "25575",
        min: Some(1),
        max: Some(65535),
    },
    ItzgPropertySpec {
        key: "ENABLE_QUERY",
        alias: Some("QUERY_ENABLED"),
        property: "enable-query",
        label: "Enable GS4 Query",
        description: "Enable GameSpy4 server query protocol.",
        category: "performance",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "QUERY_PORT",
        alias: None,
        property: "query.port",
        label: "Query port",
        description: "UDP port for GS4 query listener.",
        category: "performance",
        kind: PropertyKind::Integer,
        options: &[],
        default_value: "25565",
        min: Some(1),
        max: Some(65535),
    },
    ItzgPropertySpec {
        key: "BROADCAST_CONSOLE_TO_OPS",
        alias: None,
        property: "broadcast-console-to-ops",
        label: "Broadcast console to OPs",
        description: "Send console command outputs to all online operators.",
        category: "performance",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "BROADCAST_RCON_TO_OPS",
        alias: None,
        property: "broadcast-rcon-to-ops",
        label: "Broadcast RCON to OPs",
        description: "Send RCON command outputs to all online operators.",
        category: "performance",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    // --- Resource Pack & itzg server.properties Controls ---
    ItzgPropertySpec {
        key: "RESOURCE_PACK",
        alias: None,
        property: "resource-pack",
        label: "Resource pack URL",
        description: "Optional download URL for a server resource pack.",
        category: "controls",
        kind: PropertyKind::String,
        options: &[],
        default_value: "",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "RESOURCE_PACK_SHA1",
        alias: None,
        property: "resource-pack-sha1",
        label: "Resource pack SHA-1",
        description: "Optional SHA-1 checksum for the resource pack.",
        category: "controls",
        kind: PropertyKind::String,
        options: &[],
        default_value: "",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "RESOURCE_PACK_ENFORCE",
        alias: None,
        property: "require-resource-pack",
        label: "Require resource pack",
        description: "Disconnect players who decline the server resource pack.",
        category: "controls",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "OVERRIDE_SERVER_PROPERTIES",
        alias: None,
        property: "(itzg control)",
        label: "Override server.properties",
        description: "When false, keeps manual edits made directly to server.properties.",
        category: "controls",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "true",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "SKIP_SERVER_PROPERTIES",
        alias: None,
        property: "(itzg control)",
        label: "Skip server.properties",
        description: "Skip generating or touching server.properties at startup.",
        category: "controls",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
    ItzgPropertySpec {
        key: "DUMP_SERVER_PROPERTIES",
        alias: None,
        property: "(itzg control)",
        label: "Dump server.properties",
        description: "Log the final server.properties contents before server start.",
        category: "controls",
        kind: PropertyKind::Boolean,
        options: &[],
        default_value: "false",
        min: None,
        max: None,
    },
];

pub fn find_spec(key: &str) -> Option<&'static ItzgPropertySpec> {
    ITZG_SERVER_PROPERTIES.iter().find(|s| s.key == key)
}

pub fn build_property_dtos(
    container_env: &BTreeMap<String, String>,
    overrides: &BTreeMap<String, String>,
) -> Vec<ItzgPropertyDto> {
    ITZG_SERVER_PROPERTIES
        .iter()
        .map(|spec| {
            let override_value = overrides.get(spec.key).cloned();
            let value = override_value
                .clone()
                .or_else(|| container_env.get(spec.key).cloned())
                .or_else(|| spec.alias.and_then(|a| container_env.get(a).cloned()));
            ItzgPropertyDto {
                key: spec.key.to_string(),
                property: spec.property.to_string(),
                label: spec.label.to_string(),
                description: spec.description.to_string(),
                category: spec.category.to_string(),
                kind: spec.kind,
                options: spec.options.iter().map(|s| s.to_string()).collect(),
                default_value: spec.default_value.to_string(),
                min: spec.min,
                max: spec.max,
                value,
                override_value,
            }
        })
        .collect()
}

/// Validate a single environment variable update against the itzg catalog.
/// - `None` removes the Masafumi override.
/// - `Some("")` explicitly clears the property (per upstream itzg docs).
pub fn validate_property_update(
    key: &str,
    value: Option<&str>,
) -> Result<Option<String>, ApiError> {
    let spec = find_spec(key).ok_or_else(|| {
        ApiError::BadRequest(format!(
            "unsupported or non-editable server property env var: {key}"
        ))
    })?;
    let Some(raw) = value else {
        return Ok(None);
    };
    if raw.contains('\0') {
        return Err(ApiError::BadRequest(format!(
            "{key} cannot contain NUL bytes"
        )));
    }
    if raw.is_empty() {
        return Ok(Some(String::new()));
    }
    match spec.kind {
        PropertyKind::Boolean => match raw.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => Ok(Some("true".into())),
            "false" | "0" | "no" => Ok(Some("false".into())),
            _ => Err(ApiError::BadRequest(format!(
                "{key} must be true or false (got \"{raw}\")"
            ))),
        },
        PropertyKind::Integer => {
            let n: i64 = raw.trim().parse().map_err(|_| {
                ApiError::BadRequest(format!("{key} must be an integer (got \"{raw}\")"))
            })?;
            if let Some(min) = spec.min {
                if n < min {
                    return Err(ApiError::BadRequest(format!(
                        "{key} must be at least {min} (got {n})"
                    )));
                }
            }
            if let Some(max) = spec.max {
                if n > max {
                    return Err(ApiError::BadRequest(format!(
                        "{key} must be at most {max} (got {n})"
                    )));
                }
            }
            Ok(Some(n.to_string()))
        }
        PropertyKind::Enum => {
            let trimmed = raw.trim();
            if let Some(matched) = spec
                .options
                .iter()
                .find(|o| o.eq_ignore_ascii_case(trimmed))
            {
                Ok(Some((*matched).to_string()))
            } else {
                Err(ApiError::BadRequest(format!(
                    "{key} must be one of: {} (got \"{raw}\")",
                    spec.options.join(", ")
                )))
            }
        }
        PropertyKind::String | PropertyKind::List => Ok(Some(raw.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_itzg_properties() {
        assert_eq!(
            validate_property_update("PVP", Some("TRUE")).unwrap(),
            Some("true".into())
        );
        assert_eq!(
            validate_property_update("MAX_PLAYERS", Some("32")).unwrap(),
            Some("32".into())
        );
        assert!(validate_property_update("MAX_PLAYERS", Some("0")).is_err());
        assert_eq!(
            validate_property_update("MODE", Some("creative")).unwrap(),
            Some("creative".into())
        );
        assert!(validate_property_update("MODE", Some("godmode")).is_err());
        assert_eq!(
            validate_property_update("RESOURCE_PACK", Some("")).unwrap(),
            Some(String::new())
        );
        assert_eq!(validate_property_update("MOTD", None).unwrap(), None);
        assert!(validate_property_update("RCON_PASSWORD", Some("nope")).is_err());
    }
}
