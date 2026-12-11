/**
 * EGroupware eTemplate2 - Avatar widget
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 * @author Hadi Nategh
 */

import {css} from "lit";
import {property} from "lit/decorators/property.js";
import {SlAvatar} from "@shoelace-style/shoelace";
import {et2_IDetachedDOM} from "../et2_core_interfaces";
import {egw} from "../../jsapi/egw_global";
import shoelace from "../Styles/shoelace";
import {Et2Dialog} from "../Et2Dialog/Et2Dialog";
import {cropperStyles} from "./cropperStyles";
import type Cropper from "cropperjs";
import type {Et2Button} from "../Et2Button/Et2Button";
import {Et2Widget} from "../Et2Widget/Et2Widget";
import {CachedQueueMixin} from "../Et2Widget/CachedQueueMixin";

import styles from "./Et2Avatar.styles";
/**
 * Avatars are used to represent a person or profile.
 *
 * @slot icon The default icon to use when no image or initials are provided.
 *
 * @event sl-error	The image could not be loaded. This may because of an invalid URL, a temporary network condition, or some unknown cause.
 *
 * @csspart base	The component’s base wrapper.
 * @csspart icon	The container that wraps the avatar’s icon.
 * @csspart initials	The container that wraps the avatar’s initials.
 * @csspart image	The avatar image. Only shown when the image attribute is set, or when contactId has an associated avatar image
 */
export class Et2Avatar extends CachedQueueMixin(Et2Widget(SlAvatar)) implements et2_IDetachedDOM
{
	private _contactId;
	/**
	 * The avatar.php URL we looked up ourselves for the current contactId, as opposed to an image
	 * handed to us from outside.  Only ours may be thrown away when the contact changes.
	 */
	private _fetchedImage : string;
	private _delBtn: HTMLElement;
	private _editBtn : HTMLElement;
	/**
	 * Cropper.js instance on our image, while crop is on and there is an image
	 */
	private _cropper : Cropper;
	/**
	 * The <img> the cropper is attached to, and the image (URL) it was last given,
	 * to tell when it needs a new one
	 */
	private _croppedImg : HTMLImageElement;
	private _croppedImage : string;
	/**
	 * Settles once the cropper matches the current image, see _updateCropper()
	 */
	private _cropperReady : Promise<void> = Promise.resolve();

	static get styles()
	{
		return [
			...super.styles,
			shoelace,
			//set absolute position on edit icons so it does not interfere with flex positioning of initials
			styles
		];
	}

	/**
	 * The label of the image
	 * Actually not used as label, but we put it as title
	 */
	@property()
	label = "";

	/**
	 * The shape of the avatar
	 * circle | square | rounded
	 */
	@property({type: String, reflect: true})
	shape : string = "rounded";

	/**
	 * Make avatar widget editable to be able to crop profile picture or upload a new photo
	 */
	@property({type: Boolean}) editable = false;

	/**
	 * Deliberately NOT reflected.
	 *
	 * For a contactId we resolve the URL asynchronously (cachedQueue() in the contactId
	 * setter, since only the server knows whether a contact has a photo), so it lands after
	 * this widget has already rendered once.  Reflecting it wrote that late answer back into
	 * the host's attributes - and Et2Datagrid renders a row by handing rowElement.outerHTML
	 * to lit's unsafeHTML(), which replaces the whole row node whenever that string differs
	 * from last time.  So every avatar that resolved an image tore its entire row down and
	 * rebuilt it, re-running every widget constructor in it, purely because one attribute
	 * appeared after the fact.  Nothing reads the attribute (no :host([image]) rule, here or
	 * in Shoelace's own avatar styles), and attribute -> property still works for templates
	 * that set image="..." - only the property -> attribute direction is dropped.
	 */
	@property({type: String})
	image = "";

	@property({type: Boolean})
	crop = false;

	/**
	 * Explicitly specify the avatar size.
	 * Better to set the --size CSS variable in app.css, since it allows inheritance and overriding
	 */
	@property()
	size;

	// Cached Queue Mixin
	// Pinned, as the mixin otherwise defaults it to the name of whichever subclass happens to be
	// constructed first.  Et2LAvatar asks the same endpoint with the same parameters, so it has to
	// share this cache (and request queue) instead of getting one of its own.
	protected static widgetCacheKey = "Et2Avatar";
	protected static searchUrl = "EGroupware\\Api\\Etemplate\\Widget\\Avatar::ajax_image_check";

	constructor()
	{
		super();
		this.image = this.image || this.getAttribute("src");
	}

	/**
	 * Drop an image that is still an unresolved row expression before it is rendered
	 *
	 * A datagrid row is stamped from its row template and its widgets get their row data a frame
	 * later. Until then an attribute like image="$row_cont[photo]" holds the bare placeholder
	 * (eg. "$photo"), which <img> would request from the server as a relative URL. An image URL
	 * never starts with "$", so such a value is treated as no image; the real value replaces it
	 * when the row data arrives.
	 */
	willUpdate(changedProperties)
	{
		super.willUpdate(changedProperties);
		if(changedProperties.has("image") && typeof this.image === "string" && this.image.startsWith("$"))
		{
			this.image = "";
		}
	}

	/**
	 * Handle changes that have to happen based on changes to properties
	 *
	 */
	updated(changedProperties)
	{
		super.updated(changedProperties);

		if((this.crop || this._cropper) &&
			(changedProperties.has("crop") || changedProperties.has("image") || changedProperties.has("readonly")))
		{
			this._cropperReady = this._updateCropper();
		}
		if (changedProperties.has("size"))
		{
			if(this.size && this.size.match(/\d/))
			{
				this.style.setProperty('--size', this.size);
			}
			else
			{
				this.style.removeProperty("--size")
			}
		}
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this._stopCropper();
	}

	private _stopCropper()
	{
		this._cropper?.destroy();
		this._cropper = null;
		this._croppedImg = null;
		this._croppedImage = undefined;
	}

	/**
	 * Start, update or stop the cropper to match crop, readonly and the current image
	 *
	 * Cropper.js and its styles are only loaded once an avatar actually crops (the one in the edit
	 * avatar dialog), so the many avatars elsewhere neither download nor style for it.
	 * The crop box is square and starts out covering as much of the image as fits.
	 */
	private async _updateCropper() : Promise<void>
	{
		const img = <HTMLImageElement>this._imageNode;
		if(!this.crop || this.readonly || !img || !this.image)
		{
			this._stopCropper();
			return;
		}
		const {default: CropperClass} = await import("cropperjs");

		// Things may have moved on while Cropper.js was loading
		if(img !== this._imageNode || !this.crop || this.readonly || !this.image)
		{
			return;
		}
		const sheet = cropperStyles.styleSheet;
		if(sheet && !this.shadowRoot.adoptedStyleSheets.includes(sheet))
		{
			this.shadowRoot.adoptedStyleSheets = [...this.shadowRoot.adoptedStyleSheets, sheet];
		}
		if(this._cropper && this._croppedImg === img && this._croppedImage === this.image)
		{
			return;
		}
		// Cropper.js reports "ready" on the <img> once it has (re)built itself around the image.
		// A broken image never gets there, so give up waiting on an error.
		const ready = new Promise<void>(resolve =>
		{
			const done = () =>
			{
				img.removeEventListener("ready", done);
				img.removeEventListener("error", done);
				resolve();
			};
			img.addEventListener("ready", done);
			img.addEventListener("error", done);
		});
		this._croppedImage = this.image;
		if(this._cropper && this._croppedImg === img)
		{
			// Same <img> with a new image
			this._cropper.replace(this.image);
		}
		else
		{
			this._cropper?.destroy();
			this._cropper = new CropperClass(img, {aspectRatio: 1, autoCropArea: 1});
			this._croppedImg = img;
		}
		return ready;
	}

	/**
	 * Resolves once the cropper has caught up with the current image (or there is none to crop)
	 */
	get cropperComplete() : Promise<void>
	{
		return this._cropperReady;
	}

	/**
	 * The cropped part of the image as a canvas, or null when not cropping
	 */
	getCroppedCanvas() : HTMLCanvasElement | null
	{
		return this._cropper?.getCroppedCanvas() ?? null;
	}

	/**
	 * Undo rotation and put the crop box back where it started
	 */
	resetCrop()
	{
		this._cropper?.reset();
	}

	/**
	 * Rotate the image being cropped
	 *
	 * @param {number} degrees positive turns clockwise
	 */
	rotateCrop(degrees : number)
	{
		this._cropper?.rotate(degrees);
	}

	firstUpdated()
	{
		let self = this;
		if (this.contactId && this.editable)
		{
			egw(window).json(
				'addressbook.addressbook_ui.ajax_noPhotoExists',
				[this.contactId],
				function(noPhotoExists)
				{
					if (noPhotoExists) self.image="";
					self._buildEditableLayer(noPhotoExists);
				}
			).sendRequest(true);
		}
	}


	get contactId()
	{
		return this._contactId;
	}

	static RFC822EMAIL = /<([^<>]+)>$/;

	/**
	 * Function to set contactId
	 * contactId could be in one of these formats:
	 *		'number', will be considered as contact_id
	 *		'contact:number', similar to above
	 *		'account:number', will be considered as account id
	 *		'email:<email>', will be considered as email address
	 * @example: contactId = "account:4"
	 *
	 * @param {string} _contactId contact id could be as above-mentioned formats
	 */
	@property({type: String, noAccessor: true})
	set contactId(_contactId : string)
	{
		let oldContactId = this._contactId;
		this._contactId = _contactId;

		// An image we looked up belongs to the contact we looked it up for.  These widgets get
		// recycled onto a different contact (eg. the tags of a multiple et2-select-account, or
		// nextmatch rows), and keeping the old URL would show the previous contact's photo under
		// the new contact's name.  An image set from outside is not ours to discard.
		if(_contactId !== oldContactId && this.image && this.image === this._fetchedImage)
		{
			this._fetchedImage = undefined;
			this.image = "";
		}

		if(!_contactId || this.image)
		{
			this.requestUpdate("contactId", oldContactId);
			return;
		}

		const params = {no_gen: true};
		let id = 'contact_id';
		let parsedId = "";

		if(!_contactId)
		{
			parsedId = null;
		}
		else if(_contactId.startsWith('account:'))
		{
			id = 'account_id';
			parsedId = _contactId.substring(8);
		}
		else if(_contactId.startsWith('email:'))
		{
			id = 'email';
			const matches = Et2Avatar.RFC822EMAIL.exec(_contactId);
			parsedId = matches ? matches[1] : _contactId.substring(6);
		}
		else
		{
			id = 'contact_id';
			parsedId = _contactId.replace('contact:', '');
		}
		if(_contactId)
		{
			if(!parsedId)
			{
				this.image = null;
			}
			// if our image (incl. cache-buster) already includes the correct id, use that one
			else if(!this.image || !this.image.match("(&|\\?)" + id + "=" + encodeURIComponent(parsedId) + "(&|$)"))
			{
				/**
				 * To reduce the number of server requests that result in 404 because there is no avatar,
				 * we cacheQueue the request and only set actual image if server reports there is an avatar image.
				 */
				this.cachedQueue([`${id}:${parsedId}`]).then((hasImage) =>
				{
					// contactId may have moved on while we were waiting - that answer is not ours
					if(this._contactId !== _contactId)
					{
						return;
					}
					if(!hasImage)
					{
						this.image = null;
						return;
					}

					params[id] = parsedId;
					this.image = this._fetchedImage = this.egw().link('/api/avatar.php', params);
				});
			}
			this.requestUpdate("contactId");
		}
	}

	set value(_value)
	{
		this.contactId = _value;
	}

	/**
	 * set the image source
	 * @deprecated please use image instead
	 * @param _value
	 */
	set src(_value)
	{
		this.image = _value;
	}

	get _baseNode()
	{
		return this.shadowRoot.querySelector("[part='base']");
	}

	get _imageNode()
	{
		return this.shadowRoot.querySelector("[part='image']");
	}

	/**
	 * Build Editable Mask Layer (EML) in order to show edit/delete actions
	 * on top of profile picture.
	 * @param {boolean} _noDelete disable delete button in initialization
	 */
	private _buildEditableLayer(_noDelete : boolean)
	{
		let self = this;
		this._editBtn = document.createElement('et2-button-icon');
		this._editBtn.setAttribute('image', 'pencil');
		this._editBtn.setAttribute('part', 'edit');
		this._editBtn.classList.add('edit');
		this._editBtn.noSubmit = true;
		this._delBtn = <Et2Button>document.createElement('et2-button-icon');
		this._delBtn.setAttribute('image', 'delete');
		this._delBtn.setAttribute('part', 'edit');
		this._delBtn.classList.add('delete');
		this._delBtn.noSubmit = true;
		this._baseNode.append(this._editBtn);
		this._baseNode.append(this._delBtn);

		// disable the delete button if no delete is set
		this._delBtn.disabled = _noDelete;

		// bind click handler to edit button
		this._editBtn.addEventListener('click', this.editButtonClickHandler.bind(this));

		// bind click handler to del button
		this._delBtn.addEventListener('click', this.delButtonClickHandler.bind(this));
	}

	/**
	 * click handler to handle click on edit button
	 */
	editButtonClickHandler()
	{
		const buttons = [
			{"button_id": 1, label: this.egw().lang('save'), id: 'save', image: 'check', "default": true},
			{"button_id": 0, label: this.egw().lang('cancel'), id: 'cancel', image: 'cancelled'}
		];
		const value = {
			contactId: this.contactId,
			src: this.image
		}
		this._editDialog(egw.lang('Edit avatar'), value, buttons, null);
	}

	/**
	 * Build edit dialog
	 * @param _title
	 * @param _value
	 * @param _buttons
	 * @param _egw_or_appname
	 */
	private _editDialog(_title, _value, _buttons, _egw_or_appname)
	{
		let dialog = new Et2Dialog(this.egw());
		dialog.transformAttributes({
			callback: this.__editDialogCallback.bind(this),
			title: _title || egw.lang('Input required'),
			buttons: _buttons || Et2Dialog.BUTTONS_OK_CANCEL,
			value: {
				etemplate_exec_id: this.getInstanceManager().etemplate_exec_id,
				content: _value
			},
			width: "90%",
			height: "450",
			resizable: false,
			position: "top+10",
			template: egw.webserverUrl + '/api/templates/default/avatar_edit.xet'
		});
		document.body.appendChild(dialog);
		dialog.updateComplete.then(() =>
		{
			dialog.querySelector("#avatar_edit_buttons").addEventListener("click", this._handleRotate);
		});
		return dialog;
	}

	/**
	 * Edit dialog callback function
	 * @param _buttons
	 * @param _value
	 */
	private __editDialogCallback(_buttons, _value)
	{
		const widget = <Et2Avatar>document.getElementById('avatar_edit_cropper_image');
		switch(_buttons)
		{
			case 0:
				return true;
			case 1:
				const canvas = widget?.getCroppedCanvas();
				if(!canvas)
				{
					// nothing to crop, eg. no photo was uploaded
					return true;
				}
				this.image = canvas.toDataURL("image/jpeg", 1.0)
				this.requestUpdate('image');
				this.egw().json('addressbook.addressbook_ui.ajax_update_photo',
					[this.getInstanceManager().etemplate_exec_id,  this.image],
					this.__editAjaxUpdatePhotoCallback.bind(this)).sendRequest();
				break;
			default:
				return false;
		}
	}

	private _handleRotate(event)
	{
		const widget = <Et2Avatar>document.getElementById('avatar_edit_cropper_image');
		switch(event.target.id)
		{
			case 'rotate_reset':
				widget?.resetCrop();
				return false;
			case 'rotate_l':
				widget?.rotateCrop(-90);
				return false;
			case 'rotate_r':
				widget?.rotateCrop(90);
				return false;
		}
	}

	/**
	 * Edit ajax update photo response callback
	 * @param response
	 */
	private __editAjaxUpdatePhotoCallback(response)
	{
		if(response)
		{
			this._delBtn.style.visibility = 'visible';
		}
	}

	/**
	 * click handler to handel click on delete button
	 */
	delButtonClickHandler()
	{
		//build delete dialog
		Et2Dialog.show_dialog(this._delBtnDialogCallback.bind(this), egw.lang('Delete this photo?'), egw.lang('Delete'),
			null, Et2Dialog.BUTTONS_YES_NO);
	}

	/**
	 * del dialog callback function
	 * @param _btn
	 */
	private _delBtnDialogCallback(_btn)
	{
		if(_btn == Et2Dialog.YES_BUTTON)
		{
			this.egw().json('addressbook.addressbook_ui.ajax_update_photo',
				[this.getInstanceManager().etemplate_exec_id, null],
				this.__delAjaxUpdatePhotoCallback.bind(this)).sendRequest();
		}
	}

	/**
	 * Del ajax update photo response callback
	 * @param response
	 */
	private __delAjaxUpdatePhotoCallback(response)
	{
		if(response)
		{
			this.image =  '';
			this._delBtn.style.visibility = 'none';
			egw.refresh('Avatar Deleted.', egw.app_name());
		}
	}

	/**
	 * Show a photo uploaded in the edit avatar dialog in its cropping avatar
	 *
	 * The upload widget stays busy until the cropper has loaded the new photo.
	 * @param {CustomEvent} e upload event, the file is in e.detail.file
	 */
	static uploadAvatar_onFinish(e)
	{
		const file = e.detail.file;
		let reader = new FileReader();
		const fileWidget = e.target;
		fileWidget.loading = true;
		reader.onload = function (e)
		{
			const widget = <Et2Avatar>document.getElementById('avatar_edit_cropper_image');
			widget.image = <string>e.target.result;
			// Wait for the image to render and the cropper to load it
			widget.updateComplete.then(() => widget.cropperComplete).then(() =>
			{
				fileWidget.loading = false;
				fileWidget.requestUpdate("loading", true);
			});
			fileWidget.value = {};
		};
		reader.readAsDataURL(file);
	}

	/**
	 *
	 */
	getDetachedAttributes(_attrs : string[])
	{
		_attrs.push("contactId", "label", "href", "image", "statustext");
	}

	getDetachedNodes()
	{
		return [<HTMLElement><unknown>this];
	}

	setDetachedAttributes(_nodes, _values)
	{
		for(let attr in _values)
		{
			this[attr] = _values[attr];
		}
	}
}

customElements.define("et2-avatar", Et2Avatar);
// make et2_avatar publicly available as we need to call it from templates
{
	window['et2_avatar'] = Et2Avatar;
	window['Et2Avatar'] = Et2Avatar;
}