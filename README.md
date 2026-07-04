# Trystero P2P Torrent Chat

A decentralized, peer-to-peer chat application built with Trystero that leverages torrent technology for secure and private messaging.

## Overview

Trystero P2P Torrent Chat is a browser-based application that enables direct, encrypted communication between peers without requiring a central server. By utilizing peer-to-peer technology and torrent-based data transfer, it ensures privacy, security, and independence from centralized infrastructure.

## Features

- **Peer-to-Peer Communication**: Direct messaging between peers without intermediaries
- **Torrent-Based**: Leverages torrent technology for efficient data transfer
- **Decentralized**: No central server required - run it locally or share it with peers
- **Browser-Based**: Access through any modern web browser
- **Encrypted**: Secure communication channels between connected peers
- **Privacy-First**: Your messages stay between you and your peers

## Getting Started

### Prerequisites

- Modern web browser with WebRTC support (Chrome, Firefox, Edge, Safari)
- Basic understanding of P2P networking concepts

### Installation

1. Clone the repository:
```bash
git clone https://github.com/pikaschool1957-tech/Trystero-P2P-Torrent-Chat.git
cd Trystero-P2P-Torrent-Chat
```

2. Open the application in your browser:
```bash
# Simply open index.html in your browser
open index.html
```

Or use a local server:
```bash
python -m http.server 8000
# Then visit http://localhost:8000
```

## Usage

1. Open the application in your web browser
2. Your peer ID is automatically generated
3. Share your peer ID or connection string with others
4. Enter their peer ID to establish a connection
5. Start chatting securely!

## How It Works

- **Trystero**: Handles peer discovery and WebRTC connections
- **Torrent Protocol**: Enables efficient data transfer between peers
- **End-to-End Encryption**: All messages are encrypted before transmission
- **No Server**: All communication happens directly between peers

## Technology Stack

- **Frontend**: HTML, CSS, JavaScript
- **P2P Framework**: Trystero
- **Protocol**: WebRTC + Torrent
- **Encryption**: Built-in WebRTC encryption

## Project Structure

```
Trystero-P2P-Torrent-Chat/
├── index.html          # Main application file
├── README.md           # This file
└── [other assets]      # CSS, JavaScript, media files
```

## Security Considerations

- Messages are encrypted between peers
- No central server means no data collection
- Peers communicate directly without intermediaries
- Ensure you trust the peers you connect with
- Close connections when finished chatting

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

## License

This project is open source and available under the MIT License.

## Troubleshooting

### Connection Issues
- Ensure both peers have WebRTC enabled
- Check firewall settings
- Verify peer IDs are entered correctly
- Both parties should be on the same network or have proper port forwarding

### Message Delivery
- Maintain an active connection between peers
- Check browser console for error messages
- Refresh the page if connection is lost

## Support

For issues and questions, please open an issue on the GitHub repository.

## Acknowledgments

- Built with [Trystero](https://github.com/cognitivecompute/trystero)
- Inspired by decentralized communication protocols
- Community contributions and feedback

---

**Note**: This is a peer-to-peer application. Ensure you understand P2P security implications before using it for sensitive communications.
