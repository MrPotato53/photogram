pub mod utils;
pub mod projects;
pub mod media;
pub mod preferences;
pub mod templates;
pub mod export;
pub mod project_trash;

// Re-export all commands for easy access
pub use projects::*;
pub use media::*;
pub use preferences::*;
pub use templates::*;
pub use export::*;
pub use project_trash::{delete_project, restore_project};
